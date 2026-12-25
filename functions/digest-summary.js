'use strict';

const { PET_EVENT_TYPES } = require('./pet-notification');

const LEGACY_SYNC_CONFLICT = /另一台裝置已更新此班|資料已在其他分頁或同步中更新|雲端同步衝突/i;

function clip(value, length) {
  return String(value == null ? '' : value).slice(0, length);
}

// ─────────────────────────────────────────────────────────────
// 🏷️ 事件來源系統
//
// notifyUsage 不只班級小管家在用：同一個 Firebase 專案也是「剛好學」(cagoooo/Akailao)
// 的後端，它的錯誤、登入也走這支函式，過去全部被標成「班級小管家」，害人以為是
// 班級小管家壞了（2026-10-08）。兩站都在 cagoooo.github.io 底下、共用同一個
// localStorage 佇列鍵，A 站排隊的事件可能由 B 站送出，所以來源只能看事件本身，
// 不能看是哪個頁面送的。
// ─────────────────────────────────────────────────────────────
const APP_LABELS = { class: '班級小管家', akailao: '剛好學' };
// 只有剛好學會送的事件型別
const AKAILAO_ONLY_TYPES = new Set(['create', 'feature', 'ai_api', 'class_end']);

/**
 * 判斷事件來自哪個系統。新版前端會帶 app；舊版（快取中的頁面）沒帶時看欄位特徵：
 * 剛好學的事件帶 role／classroom，錯誤不附網址；班級小管家的錯誤一定附 url。
 */
function resolveSourceApp(event) {
  if (!event || typeof event !== 'object') return 'class';
  const app = String(event.app || '').trim().toLowerCase();
  if (Object.hasOwn(APP_LABELS, app)) return app;
  if (Object.hasOwn(event, 'role') || Object.hasOwn(event, 'classroom')) return 'akailao';
  if (AKAILAO_ONLY_TYPES.has(event.type)) return 'akailao';
  // 剛好學的錯誤只有 message／context；班級小管家的錯誤附網址，寵物、同步錯誤還帶班級與操作欄位
  if (event.type === 'error' && !event.url && !event.feature && !event.operation
    && !event.failureStage && !event.classId) return 'akailao';
  return 'class';
}

function appLabel(app) {
  return APP_LABELS[app] || APP_LABELS.class;
}

// 開頭的表情符號（含膚色、變體選擇字元、組合字元），不含一般數字與 #／*
const LEADING_EMOJI = /^((?:[\p{Extended_Pictographic}\p{Emoji_Modifier}⃣️‍])+)\s*/u;

/**
 * 摘要文字標上平台：「🐞 【剛好學】系統發生錯誤…」。手機推播只看得到這一行，
 * 所以平台名放在最前面（表情符號之後）。已經標過的不重複加。
 */
function withPlatformText(text, label) {
  const raw = String(text == null ? '' : text);
  const tag = `【${label}】`;
  if (raw.startsWith(tag)) return raw;
  const match = raw.match(LEADING_EMOJI);
  if (!match) return tag + raw;
  const rest = raw.slice(match[0].length);
  if (rest.startsWith(tag)) return raw;
  return `${match[1]} ${tag}${rest}`;
}

/** 卡片標題標上平台：「🐞 系統發生錯誤｜剛好學」。已經標過的不重複加。 */
function withPlatformTitle(title, label) {
  const raw = String(title == null ? '' : title);
  const tag = `｜${label}`;
  return raw.endsWith(tag) ? raw : raw + tag;
}

/** 在即時通知（純文字摘要＋卡片標題＋副標題）標上來源系統，手機預覽一眼就看得出是哪一站。 */
function withSourceApp(payload, app, kind = '使用情形') {
  const label = appLabel(app);
  const out = { ...payload, text: withPlatformText(payload.text || '', label) };
  out.cardsV2 = (payload.cardsV2 || []).map((entry) => {
    const header = { ...(entry.card && entry.card.header), subtitle: `${label} · ${kind}` };
    if (header.title) header.title = withPlatformTitle(header.title, label);
    return { ...entry, card: { ...entry.card, header } };
  });
  return out;
}

function canonicalFeatureLabel(value) {
  const label = clip(value, 40).trim();
  return /^pets$/i.test(label) ? '班級寵物' : label;
}

function canonicalizeFeatureStats(raw) {
  const stats = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return stats;
  Object.keys(raw).slice(0, 40).forEach((key) => {
    const count = Number(raw[key]);
    const label = canonicalFeatureLabel(key);
    if (!label || !Number.isFinite(count) || count <= 0) return;
    const safeCount = Math.min(Math.round(count), 99999);
    stats[label] = Math.min((stats[label] || 0) + safeCount, 99999);
  });
  return stats;
}

function isExpectedSyncWait(event) {
  if (event?.type !== 'error' || event.feature !== 'pet' || event.operation !== 'cloud_sync') return false;
  // 完整字串比對：登入／離線等待，以及同步途中斷線、中途換帳號（舊版頁面送出時沒有 code）
  return [
    '請先登入 Google 帳號',
    '已存本機，恢復連線後再同步',
    '目前離線，請恢復連線後再讀取雲端',
    '目前離線，恢復連線後會再同步',
    '登入帳號已改變，已停止同步',
  ].includes(String(event.message || '').trim());
}

// Firestore 明確表示用戶端離線時，保留事件供診斷，但不當作程式故障。
// 限定完整訊息與 unavailable 階段，避免隱藏其他暫時性伺服器錯誤。
function isRecoverableOfflineSync(event) {
  if (event?.type !== 'error' || event.feature !== 'pet') return false;
  // 頁面從瀏覽器暫存恢復後 Firestore 已在 pagehide 自行關閉（SDK 原文），重新整理即恢復。
  // 舊版頁面任何寵物操作都可能撞到，所以不限 cloud_sync。
  if (/^The client has already been terminated\.?$/i.test(String(event.message || '').trim())) return true;
  if (event.operation !== 'cloud_sync') return false;
  if (String(event.failureStage || '') !== 'unavailable') return false;
  const message = String(event.message || '').trim();
  return /^Failed to get document because the client is offline\.?$/i.test(message)
    || /^Failed to get documents? from server\.\s*\(However, these documents may exist in the local cache\.\s*Run again without setting source to ["']server["'] to retrieve the cached documents\.\)$/i.test(message)
    // 單筆文件、本機快取有資料的版本（Firestore SDK 9.22.0 原文）
    || /^Failed to get document from server\.\s*\(However, this document does exist in the local cache\.\s*Run again without setting source to ["']server["'] to retrieve the cached document\.\)$/i.test(message);
}

function isSyncConflictEvent(event) {
  if (!event || typeof event !== 'object') return false;
  if (event.type === 'sync_conflict') return true;
  return event.type === 'error' && (
    String(event.failureStage || '') === 'sync-conflict'
    || LEGACY_SYNC_CONFLICT.test(String(event.message || ''))
  );
}

function safeInteger(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}

function summarizeEvents(events) {
  const activeUids = new Set();
  const newTeachers = [];
  const classesCreated = [];
  const seenClassIds = new Set();
  const dataActions = [];
  const errors = [];
  const featureTotals = {};
  const syncConflictEvents = new Map();
  const upgradedClasses = new Set(), upgradedTeachers = new Set();
  const pet = {
    rewards: 0,
    rewardOccurrences: 0,
    pointsNet: 0,
    xpNet: 0,
    coinsNet: 0,
    hatches: 0,
    levelUps: 0,
    undos: 0,
    redeems: 0,
    refunds: 0,
    settings: 0,
    settingsByAction: {},
    errors: 0,
  };
  let guestEvents = 0;
  // 其他系統（剛好學）另外計，不混進班級小管家的帳號數、訪客數與錯誤數
  const otherApps = {};

  function addSyncConflict(event) {
    const classId = String(event.classId || '');
    const uid = String(event.uid || '');
    const dedupeKey = uid && classId
      ? `${event.day || ''}:${uid}:${classId}`
      : `event:${event._documentId || event.eventId || `${uid}:${event.ts || ''}:${event.message || ''}`}`;
    const existing = syncConflictEvents.get(dedupeKey) || {
      cloudDivergence: false,
      legacyBaselineDifference: false,
    };
    // notify=true means there was a known baseline or a confirmed transaction race.
    // It still does not prove that the other writer was a separate physical device.
    existing.cloudDivergence = existing.cloudDivergence || event.type === 'sync_conflict' && event.notify === true;
    existing.legacyBaselineDifference = existing.legacyBaselineDifference
      || event.type === 'sync_conflict' && event.source === 'legacy-divergence';
    syncConflictEvents.set(dedupeKey, existing);
  }

  (Array.isArray(events) ? events : []).forEach((d) => {
    if (!d || typeof d !== 'object') return;
    const app = resolveSourceApp(d);
    if (app !== 'class') {
      (otherApps[app] = otherApps[app] || []).push(d);
      return;
    }
    if (d.uid) activeUids.add(d.uid);
    else if (d.type === 'session_start') guestEvents++;

    if (isExpectedSyncWait(d)) return;
    if (d.type === 'sync_upgrade') {
      upgradedClasses.add(`${d.uid || ''}:${d.classId || ''}`);
      if (d.uid) upgradedTeachers.add(d.uid);
      return;
    }
    if (isSyncConflictEvent(d)) {
      addSyncConflict(d);
      return;
    }

    switch (d.type) {
      case 'login_new':
        newTeachers.push(d.label || d.email || '未具名老師');
        break;
      case 'class_create': {
        const classId = String(d.classId || '');
        const classKey = classId && d.uid ? `${d.uid}:${classId}` : '';
        if (classKey && seenClassIds.has(classKey)) break;
        if (classKey) seenClassIds.add(classKey);
        classesCreated.push({ classId, name: d.className || '(未命名)', who: d.name || d.email || '' });
        break;
      }
      case 'data_action':
        dataActions.push({ action: d.action || '', details: d.details || '', who: d.name || d.email || '' });
        break;
      case 'error':
        if (isRecoverableOfflineSync(d)) break;
        errors.push({ message: d.message || '', context: d.context || '', who: d.name || d.email || '' });
        if (d.feature === 'pet') pet.errors++;
        break;
      case 'feature_summary':
        Object.entries(canonicalizeFeatureStats(d.stats)).forEach(([label, count]) => {
          featureTotals[label] = (featureTotals[label] || 0) + count;
        });
        break;
      default:
        if (PET_EVENT_TYPES.has(d.type)) {
          const count = Math.max(1, safeInteger(d.count, 1));
          if (d.type === 'pet_reward') {
            pet.rewards++;
            pet.rewardOccurrences += count;
            pet.pointsNet += safeInteger(d.points) * count;
            pet.xpNet += safeInteger(d.xp) * count;
            pet.coinsNet += safeInteger(d.coins) * count;
          }
          if (d.type === 'pet_hatch') pet.hatches += count;
          if (d.type === 'pet_level_up') pet.levelUps += count;
          if (d.type === 'pet_undo') {
            pet.undos += count;
            // Undo events already contain totals across the original batch.
            pet.pointsNet -= safeInteger(d.points);
            pet.xpNet -= safeInteger(d.xp);
            pet.coinsNet -= safeInteger(d.coins);
          }
          if (d.type === 'pet_shop_redeem') pet.redeems += count;
          if (d.type === 'pet_shop_refund') pet.refunds += count;
          if (d.type === 'pet_settings') {
            pet.settings++;
            const action = clip(d.action || '其他設定', 40).trim() || '其他設定';
            pet.settingsByAction[action] = (pet.settingsByAction[action] || 0) + 1;
          }
        }
        break;
    }
  });

  const conflictRows = [...syncConflictEvents.values()];
  const syncConflicts = {
    total: conflictRows.length,
    cloudDivergence: conflictRows.filter((event) => event.cloudDivergence).length,
    legacyBaselineDifference: conflictRows.filter((event) => !event.cloudDivergence && event.legacyBaselineDifference).length,
    sourceUnverified: conflictRows.filter((event) => !event.cloudDivergence && !event.legacyBaselineDifference).length,
  };
  const hotFeatures = Object.keys(featureTotals)
    .map((label) => ({ label, count: featureTotals[label] }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);

  return {
    activeTeachers: activeUids.size,
    guestEvents,
    newTeachers,
    classesCreated,
    dataActions,
    errors,
    syncConflicts,
    syncUpgrades: { classes: upgradedClasses.size, teachers: upgradedTeachers.size },
    pet,
    hotFeatures,
    apps: Object.fromEntries(Object.entries(otherApps).map(([app, list]) => [app, summarizeOtherApp(list)])),
  };
}

/** 其他系統只需要「有沒有人在用、有沒有出錯」：帳號數與錯誤清單。 */
/**
 * 剛好學：學生輸入的教室代碼找不到開著的教室（多為打錯或老師還沒開課），不是系統故障。
 * 戰報另外列一行、不算進錯誤數，免得真正的錯誤被擠到前三則以外。
 */
function isStudentWrongClassroomCode(d) {
  return d.context === 'student-join-classroom-not-exists'
    || /查無開啟中的教室/.test(String(d.message || ''));
}

function summarizeOtherApp(events) {
  const googleUids = new Set(), anonymousUids = new Set();
  const errors = [];
  const wrongCodes = [];
  let guestEvents = 0;
  // 課堂活動（剛好學專屬事件）：開課、下課、AI 使用、課堂功能
  const classrooms = new Set();
  const featureCounts = {};
  let creates = 0, classEnds = 0, classEndStudents = 0, aiCalls = 0;
  events.forEach((d) => {
    if (d.uid) (d.anonymous ? anonymousUids : googleUids).add(d.uid);
    else if (d.type === 'session_start') guestEvents++;
    if (d.type === 'create') { creates++; if (d.classroom) classrooms.add(String(d.classroom)); return; }
    if (d.type === 'class_end') { classEnds++; classEndStudents += safeInteger(d.studentCount); return; }
    if (d.type === 'ai_api') { aiCalls++; return; }
    if (d.type === 'feature') {
      const label = clip(d.label || d.feature || '', 40).trim();
      if (label) featureCounts[label] = (featureCounts[label] || 0) + 1;
      return;
    }
    if (d.type === 'error' && isStudentWrongClassroomCode(d)) {
      const code = /「([^」]{1,40})」/.exec(String(d.message || ''));
      wrongCodes.push(code ? code[1] : '');
      return;
    }
    if (d.type === 'error' && !isExpectedSyncWait(d) && !isRecoverableOfflineSync(d)) {
      errors.push({ message: d.message || '', context: d.context || '', who: d.name || d.email || '' });
    }
  });
  return {
    events: events.length, accounts: googleUids.size, anonymous: anonymousUids.size, guestEvents, errors,
    wrongCodeCount: wrongCodes.length,
    wrongCodeSamples: [...new Set(wrongCodes.filter(Boolean))].slice(0, 3),
    creates, classEnds, classEndStudents, aiCalls,
    hotFeatures: Object.keys(featureCounts)
      .map((label) => ({ label, count: featureCounts[label] }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 4),
  };
}

/** 剛好學的課堂活動一行；今天完全沒有就不顯示（回傳空字串，呼叫端會濾掉）。 */
function akailaoActivityLine(a) {
  const parts = [
    a.creates && `開課 ${a.creates} 次`,
    a.classEnds && `下課 ${a.classEnds} 次` + (a.classEndStudents ? `（學生共 ${a.classEndStudents} 人次）` : ''),
    a.aiCalls && `AI 使用 ${a.aiCalls} 次`,
    a.hotFeatures && a.hotFeatures.length
      && `功能：${a.hotFeatures.map((f) => `${clip(f.label, 20)} ${f.count}`).join('、')}`,
  ].filter(Boolean);
  return parts.length ? `🏫 課堂：${parts.join(' · ')}` : '';
}

function backupLine(backup) {
  if (!backup || !backup.day) return '🗄️ 備份：今日尚無紀錄 ⚠️';
  const mb = backup.bytes ? (backup.bytes / 1048576).toFixed(1) + ' MB' : '';
  const size = mb ? `${mb}／${backup.fileCount || 0} 檔` : '';
  if (backup.status === 'ok') return `🗄️ 備份 ${size} ✅`;
  if (backup.status === 'running') return '🗄️ 備份：仍在進行中 ⏳';
  if (backup.status === 'incomplete') return `🗄️ 備份：${size}，缺少完成標記 ⚠️`;
  return `🗄️ 備份失敗 ⚠️ ${clip(backup.error, 60)}`;
}

/** 舊快照清理一行；排程在 dailyUsageDigest 之前（05:30），所以當晚一定有今天的紀錄。 */
function pruneLine(prune) {
  if (!prune || !prune.day) return '🧹 舊快照清理：今日尚無紀錄 ⚠️';
  if (prune.status === 'skipped') return '🧹 舊快照清理：今日備份未成功，已暫停清理（資料未動）⚠️';
  if (prune.status === 'failed') return `🧹 舊快照清理失敗 ⚠️ ${clip(prune.error, 60)}`;
  const skippedClasses = Object.values(prune.skipped || {}).reduce((n, c) => n + safeInteger(c), 0);
  const notes = [
    prune.deferredSnapshots && `另有 ${prune.deferredSnapshots} 份明天繼續`,
    skippedClasses && `${skippedClasses} 班版本資訊不完整，未動`,
    prune.failedParts && `${prune.failedParts} 個分段刪除失敗`,
  ].filter(Boolean);
  const mark = prune.status === 'ok' && !skippedClasses ? '✅' : '⚠️';
  const days = safeInteger(prune.keepDays);
  const span = !days || days === 7 ? '一週前' : days === 14 ? '兩週前' : `${days} 天前`;
  return `🧹 清理${span}舊快照 ${safeInteger(prune.removedSnapshots)} 份${notes.length ? `（${notes.join('；')}）` : ''} ${mark}`;
}

function signed(value) {
  const number = safeInteger(value);
  return number > 0 ? `+${number}` : String(number);
}

function settingsSummary(settingsByAction) {
  return Object.entries(settingsByAction || {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([action, count]) => `${clip(action, 24)} ${count}`)
    .join('、');
}

function buildDigestPayload(day, dateLabel, sum, backup, prune) {
  const conflict = sum.syncConflicts || { total: 0, cloudDivergence: 0, legacyBaselineDifference: 0, sourceUnverified: 0 };
  const overviewLines = [`👥 當日有事件帳號 ${sum.activeTeachers} 個`];
  if (sum.newTeachers.length) {
    overviewLines.push(`🎉 新加入 ${sum.newTeachers.length} 位：${sum.newTeachers.slice(0, 5).join('、')}`);
  }
  if (sum.guestEvents) overviewLines.push(`👤 訪客造訪 ${sum.guestEvents} 人次`);
  overviewLines.push(`🏫 新建班級 ${sum.classesCreated.length} 個`);

  const sections = [{
    widgets: [{ decoratedText: { topLabel: '今日總覽', text: overviewLines.join('\n'), wrapText: true } }],
  }];

  if (sum.hotFeatures.length) {
    sections.push({
      header: '🔥 熱門功能',
      widgets: [{
        decoratedText: {
          topLabel: '功能點擊次數（跨裝置加總）',
          text: sum.hotFeatures.map((feature) => `• ${feature.label} ${feature.count} 次`).join('\n'),
          wrapText: true,
        },
      }],
    });
  }

  if (sum.classesCreated.length) {
    sections.push({
      header: '🏫 新建班級',
      widgets: [{
        decoratedText: {
          topLabel: `共 ${sum.classesCreated.length} 個（以班級 ID 去重）`,
          text: sum.classesCreated.slice(0, 8)
            .map((classroom) => `• ${classroom.name}${classroom.who ? `（${classroom.who}）` : ''}`).join('\n'),
          wrapText: true,
        },
      }],
    });
  }

  if (sum.dataActions.length) {
    sections.push({
      header: '⚙️ 重大資料操作',
      widgets: [{
        decoratedText: {
          topLabel: `共 ${sum.dataActions.length} 次`,
          text: sum.dataActions.slice(0, 8)
            .map((action) => `• ${action.action}${action.who ? `（${action.who}）` : ''}`).join('\n'),
          wrapText: true,
        },
      }],
    });
  }

  const settingsDetail = settingsSummary(sum.pet.settingsByAction);
  const petLines = [
    sum.pet.rewards && `🐾 獎勵 ${sum.pet.rewards} 批 · 受獎 ${sum.pet.rewardOccurrences} 人次`,
    sum.pet.rewards && `📊 獎勵／撤銷淨變動：分數 ${signed(sum.pet.pointsNet)}、成長 ${signed(sum.pet.xpNet)}、金幣 ${signed(sum.pet.coinsNet)}`,
    sum.pet.hatches && `🥚 孵化 ${sum.pet.hatches} 隻`,
    sum.pet.levelUps && `🌟 升級 ${sum.pet.levelUps} 隻`,
    sum.pet.undos && `↩️ 撤銷 ${sum.pet.undos} 筆`,
    sum.pet.redeems && `🛍️ 兌換 ${sum.pet.redeems} 筆`,
    sum.pet.refunds && `💰 退幣 ${sum.pet.refunds} 筆`,
    sum.pet.settings && `⚙️ 設定 ${sum.pet.settings} 次${settingsDetail ? `（${settingsDetail}）` : ''}`,
    sum.pet.errors && `🚨 失敗 ${sum.pet.errors} 則`,
  ].filter(Boolean);
  if (petLines.length) {
    sections.push({
      header: '🐾 寵物系統',
      widgets: [{ decoratedText: { topLabel: '今日寵物活動', text: petLines.join('\n'), wrapText: true } }],
    });
  }

  const akailao = sum.apps && sum.apps.akailao;
  if (akailao && akailao.events) {
    const people = [
      `Google 帳號 ${akailao.accounts} 個`,
      akailao.anonymous && `匿名 ${akailao.anonymous} 個`,
      akailao.guestEvents && `未登入造訪 ${akailao.guestEvents} 次`,
    ].filter(Boolean).join('、');
    sections.push({
      header: `🎓 ${APP_LABELS.akailao}（共用同一支通知，另外計算）`,
      widgets: [{
        decoratedText: {
          topLabel: '今日狀態',
          text: [
            `👥 有事件帳號：${people}`,
            akailaoActivityLine(akailao),
            akailao.errors.length
              ? `🐞 錯誤 ${akailao.errors.length} 則：` + akailao.errors.slice(0, 3).map((error) => clip(error.message, 60)).join('；')
              : '🐞 錯誤 0 則 ✅',
            // 學生打錯代碼不是系統故障，另外列、不算錯誤
            akailao.wrongCodeCount && `🔤 學生代碼打錯或老師尚未開課 ${akailao.wrongCodeCount} 次`
              + (akailao.wrongCodeSamples.length ? `（${akailao.wrongCodeSamples.map((c) => clip(c, 20)).join('、')}）` : ''),
          ].filter(Boolean).join('\n'),
          wrapText: true,
        },
      }],
    });
  }

  const conflictDetails = [
    `已確認雲端版本差異 ${conflict.cloudDivergence} 件`,
    conflict.legacyBaselineDifference && `舊版雲端資料首次比對差異 ${conflict.legacyBaselineDifference} 件（當時已暫停上傳以保護資料）`,
    conflict.sourceUnverified && `來源未能分類 ${conflict.sourceUnverified} 件`,
  ].filter(Boolean);
  const conflictLine = conflict.total
    ? `⚠️ 今日同步檢查（事件數）：${conflictDetails.join('；')}。請查看班級目前同步狀態，確認是否仍需處理。`
    : '⚠️ 今日雲端同步差異 0 件';
  const upgrades = sum.syncUpgrades || { classes: 0, teachers: 0 };
  const healthLines = [
    conflictLine,
    upgrades.classes && `🔄 舊版雲端資料自動升級 ${upgrades.classes} 個班級（${upgrades.teachers} 位老師），已保留雲端舊資料備份`,
    sum.errors.length
      ? `🐞 錯誤 ${sum.errors.length} 則：` + sum.errors.slice(0, 3).map((error) => clip(error.message, 60)).join('；')
      : '🐞 錯誤 0 則，一切正常 ✅',
    backupLine(backup),
  ].filter(Boolean); // 今天沒有班級升級時 upgrades.classes 是 0，不過濾會在卡片上印出一行「0」
  // 沒傳 prune（舊呼叫端）就不顯示；排程傳 null 代表今天沒紀錄，要顯示警告
  if (prune !== undefined) healthLines.push(pruneLine(prune));
  sections.push({
    header: '🐞 系統健康',
    widgets: [{ decoratedText: { topLabel: '今日狀態', text: healthLines.join('\n'), wrapText: true } }],
  });

  let text = `📈 【${APP_LABELS.class}】今日戰報 ${dateLabel}\n👥 當日有事件帳號 ${sum.activeTeachers} 個`;
  if (sum.newTeachers.length) text += ` · 🎉 新加入 ${sum.newTeachers.length} 位`;
  if (sum.classesCreated.length) text += ` · 🏫 新班級 ${sum.classesCreated.length} 個`;
  if (sum.hotFeatures.length) {
    text += `\n🔥 ${sum.hotFeatures.slice(0, 3).map((feature) => `${feature.label} ${feature.count}`).join(' · ')}`;
  }
  if (conflict.total) {
    text += `\n⚠️ 同步檢查事件 ${conflict.total} 件（版本差異 ${conflict.cloudDivergence}／舊版資料首次比對 ${conflict.legacyBaselineDifference}／來源未明 ${conflict.sourceUnverified}）`;
  }
  if (upgrades.classes) text += `
🔄 舊版雲端資料自動升級 ${upgrades.classes} 個班級`;
  if (petLines.length) text += `\n🐾 ${petLines.slice(0, 4).join(' · ')}`;
  text += `\n🐞 錯誤 ${sum.errors.length} 則`;
  if (akailao && akailao.events) {
    text += `\n🎓 ${APP_LABELS.akailao}：帳號 ${akailao.accounts} 個 · 錯誤 ${akailao.errors.length} 則`;
  }

  return {
    text,
    cardsV2: [{
      cardId: 'digest-' + day,
      card: {
        header: { title: `📈 今日戰報 ${dateLabel}｜${APP_LABELS.class}`, subtitle: '班級小管家 · 使用情形彙整' },
        sections,
      },
    }],
  };
}

/** 戰報在每天 21:00（台北）送出；這個時間點之後的事件算進隔天的戰報。 */
const DIGEST_HOUR = 21;
function digestCutoffMs(day) {
  return Date.parse(`${day}T${String(DIGEST_HOUR).padStart(2, '0')}:00:00+08:00`);
}
/** 事件寫入時間（毫秒）；拿不到就回 null。 */
function eventTimeMs(e) {
  const c = e && e.createdAt;
  if (c && typeof c.toMillis === 'function') return c.toMillis();
  const t = Date.parse((e && e.ts) || '');
  return Number.isFinite(t) ? t : null;
}
/** 會被同一份文件反覆覆寫的累計型事件（功能使用統計、升級紀錄）：只算在自己那一天，不跨日搬移。 */
function isCumulativeEvent(e) {
  return !!e && (e.type === 'feature_summary' || String(e._documentId || '').startsWith('upg_'));
}
/**
 * 挑出這一次戰報要算的事件（v3.74.4）。
 * 以前只算「今天」的事件，而戰報 21:00 就送出：21:00 以後的事件哪一天的戰報都不會出現。
 * 現在：昨天 21:00 以後 ＋ 今天 21:00 以前；累計型事件照舊只看今天那一份。
 */
function selectDigestEvents(todayEvents, yesterdayEvents, today, yesterday) {
  const todayCut = digestCutoffMs(today), yesterdayCut = digestCutoffMs(yesterday);
  const late = (yesterdayEvents || []).filter((e) => {
    if (isCumulativeEvent(e)) return false;
    const t = eventTimeMs(e);
    return t !== null && t >= yesterdayCut;
  });
  const early = (todayEvents || []).filter((e) => {
    if (isCumulativeEvent(e)) return true;
    const t = eventTimeMs(e);
    return t === null || t < todayCut;
  });
  return late.concat(early);
}

/**
 * 分頁讀完一個查詢（每頁 pageSize 筆，最多 max 筆）。以前用 limit 一次讀，超過上限就默默截斷，
 * 而且因為沒有排序，截掉的常是最新幾天（v3.74.4）。
 * @param {FirebaseFirestore.Query} query 已經排好序的查詢
 * @returns {Promise<{docs: Array, truncated: boolean}>}
 */
async function readAllPages(query, pageSize = 1000, max = 50000) {
  const docs = [];
  let last = null;
  while (docs.length < max) {
    let q = query.limit(Math.min(pageSize, max - docs.length));
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    snap.docs.forEach((d) => docs.push(d));
    if (snap.size < pageSize) return { docs, truncated: false };
    last = snap.docs[snap.docs.length - 1];
  }
  return { docs, truncated: true };
}

/**
 * 串流分頁讀取：邊讀邊交給 onDoc 彙整，不把所有 DocumentSnapshot 留在記憶體裡。
 * 適合數萬到數十萬筆事件的統計查詢，避免 Cloud Function 記憶體飆高。
 */
async function streamAllPages(query, onDoc, pageSize = 1000, max = 50000) {
  let count = 0;
  let last = null;
  while (count < max) {
    const want = Math.min(pageSize, max - count);
    let q = query.limit(want);
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    for (const doc of snap.docs) {
      onDoc(doc);
      count++;
    }
    if (snap.size < want) return { count, truncated: false };
    last = snap.docs[snap.docs.length - 1];
  }
  return { count, truncated: true };
}

function parseUtcDay(dayStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dayStr || ''));
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function formatUtcDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * 把 [sinceDay, endDay] 切分成「由新到舊」、不重疊、不缺漏的日期區間（每段最多 chunkDays 天）。
 * 讓後台分析能多段並行讀取，且萬一未來撞到總筆數上限，永遠優先保留最新日期、只裁最舊那頭。
 */
function splitDayRangesDesc(sinceDay, endDay, chunkDays = 5) {
  const startMs = parseUtcDay(sinceDay);
  const endMs = parseUtcDay(endDay);
  const step = Math.max(1, Math.floor(Number(chunkDays) || 5));
  if (startMs === null || endMs === null || startMs > endMs) return [];
  const DAY_MS = 86400000;
  const ranges = [];
  let cursor = endMs;
  while (cursor >= startMs) {
    const fromMs = Math.max(startMs, cursor - (step - 1) * DAY_MS);
    ranges.push([formatUtcDay(fromMs), formatUtcDay(cursor)]);
    cursor = fromMs - DAY_MS;
  }
  return ranges;
}

/** 建立後台使用活動分析的輕量聚合桶（供單段串流累積或總表合併）。 */
function createAnalyticsBucket() {
  return { dayMap: {}, featureTotals: {}, errorMap: {}, totalEvents: 0 };
}

/** 把單筆事件彙整進聚合桶（排除同步衝突、預期離線等待、可恢復離線與剛好學學生打錯代碼）。 */
function accumulateAnalyticsEvent(bucket, d, opts = {}) {
  bucket.totalEvents++;
  if (!d || typeof d !== 'object') return;
  const day = d.day || '';
  if (!day) return;
  if (!bucket.dayMap[day]) bucket.dayMap[day] = { day, events: 0, uids: {} };
  bucket.dayMap[day].events++;
  if (d.uid) bucket.dayMap[day].uids[d.uid] = true;

  if (d.type === 'feature_summary') {
    Object.entries(canonicalizeFeatureStats(d.stats)).forEach(([label, count]) => {
      bucket.featureTotals[label] = (bucket.featureTotals[label] || 0) + count;
    });
  }

  if (
    d.type === 'error'
    && !isSyncConflictEvent(d)
    && !isExpectedSyncWait(d)
    && !isRecoverableOfflineSync(d)
    && !isStudentWrongClassroomCode(d)
  ) {
    const redact = typeof opts.redact === 'function' ? opts.redact : (s) => s;
    const devLabel = typeof opts.deviceLabel === 'function' ? opts.deviceLabel : (s) => String(s || '');
    const msg = clip(redact(d.message), 200) || '(無訊息)';
    if (!bucket.errorMap[msg]) {
      bucket.errorMap[msg] = {
        message: msg, count: 0, uids: {}, contexts: {}, devices: {}, urls: {}, apps: {}, lastTs: '', firstDay: day,
      };
    }
    const g = bucket.errorMap[msg];
    g.count++;
    g.apps[appLabel(resolveSourceApp(d))] = true;
    if (d.uid) g.uids[d.uid] = d.name || d.email || d.uid;
    if (d.context) g.contexts[clip(redact(d.context), 80)] = true;
    if (d.ua) g.devices[devLabel(d.ua)] = true;
    if (d.url) g.urls[clip(d.url, 120)] = true;
    const ts = d.ts || '';
    if (ts > g.lastTs) g.lastTs = ts;
    if (day < g.firstDay) g.firstDay = day;
  }
}

/** 把一個日期區間的聚合桶合併進總桶（完全確定性，不受並發順序影響）。 */
function mergeAnalyticsBucket(target, part) {
  target.totalEvents += part.totalEvents;
  for (const [day, row] of Object.entries(part.dayMap)) {
    if (!target.dayMap[day]) target.dayMap[day] = { day, events: 0, uids: {} };
    target.dayMap[day].events += row.events;
    Object.assign(target.dayMap[day].uids, row.uids);
  }
  for (const [label, count] of Object.entries(part.featureTotals)) {
    target.featureTotals[label] = (target.featureTotals[label] || 0) + count;
  }
  for (const [msg, g] of Object.entries(part.errorMap)) {
    if (!target.errorMap[msg]) {
      target.errorMap[msg] = {
        message: g.message,
        count: g.count,
        uids: { ...g.uids },
        contexts: { ...g.contexts },
        devices: { ...g.devices },
        urls: { ...g.urls },
        apps: { ...g.apps },
        lastTs: g.lastTs,
        firstDay: g.firstDay,
      };
    } else {
      const dst = target.errorMap[msg];
      dst.count += g.count;
      Object.assign(dst.uids, g.uids);
      Object.assign(dst.contexts, g.contexts);
      Object.assign(dst.devices, g.devices);
      Object.assign(dst.urls, g.urls);
      Object.assign(dst.apps, g.apps);
      if (g.lastTs > dst.lastTs) dst.lastTs = g.lastTs;
      if (g.firstDay < dst.firstDay) dst.firstDay = g.firstDay;
    }
  }
}

/**
 * 由新到舊分批並行讀取並彙整近 N 天的使用事件。
 * 每一段各自串流聚合、只回傳幾 KB 的小摘要，再嚴格依「由新到舊」順序合併：
 * 既大幅加速、大幅省記憶體，又確保就算撞到總筆數上限，也永遠保留最新幾天、只裁最舊區間。
 */
async function readAnalyticsByRanges({
  sinceDay,
  endDay,
  buildRangeQuery,
  redact,
  deviceLabel,
  chunkDays = 5,
  batchSize = 3,
  pageSize = 1000,
  maxTotal = 300000,
}) {
  const ranges = splitDayRangesDesc(sinceDay, endDay, chunkDays);
  const total = createAnalyticsBucket();
  let truncated = false;

  for (let i = 0; i < ranges.length; i += batchSize) {
    const remaining = maxTotal - total.totalEvents;
    if (remaining <= 0) {
      truncated = true;
      break;
    }
    const batch = ranges.slice(i, i + batchSize);
    const parts = await Promise.all(batch.map(async ([fromDay, toDay]) => {
      const bucket = createAnalyticsBucket();
      const res = await streamAllPages(
        buildRangeQuery(fromDay, toDay),
        (doc) => accumulateAnalyticsEvent(bucket, (doc && typeof doc.data === 'function' ? doc.data() : doc) || {}, { redact, deviceLabel }),
        pageSize,
        remaining
      );
      return { fromDay, toDay, bucket, truncated: res.truncated };
    }));

    let stop = false;
    for (const part of parts) {
      if (total.totalEvents + part.bucket.totalEvents > maxTotal) {
        // 除非目前還一筆都沒收到（不可能，因為每段上限 <= remaining），否則保留整段完整、截在區間界線
        truncated = true;
        stop = true;
        break;
      }
      mergeAnalyticsBucket(total, part.bucket);
      if (part.truncated) {
        truncated = true;
        stop = true;
        break;
      }
    }
    if (stop) break;
  }

  return {
    dayMap: total.dayMap,
    featureTotals: total.featureTotals,
    errorMap: total.errorMap,
    totalEvents: total.totalEvents,
    truncated,
  };
}

module.exports = {
  APP_LABELS,
  DIGEST_HOUR,
  digestCutoffMs,
  readAllPages,
  streamAllPages,
  splitDayRangesDesc,
  createAnalyticsBucket,
  accumulateAnalyticsEvent,
  mergeAnalyticsBucket,
  readAnalyticsByRanges,
  selectDigestEvents,
  appLabel,
  resolveSourceApp,
  withSourceApp,
  withPlatformText,
  withPlatformTitle,
  backupLine,
  buildDigestPayload,
  pruneLine,
  canonicalFeatureLabel,
  canonicalizeFeatureStats,
  isRecoverableOfflineSync,
  isExpectedSyncWait,
  isStudentWrongClassroomCode,
  isSyncConflictEvent,
  summarizeEvents,
};
