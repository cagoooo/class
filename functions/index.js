/**
 * 班級小管家 — 使用情形 Google Chat 通知
 *
 * 架構：前端用「已登入的 Firebase SDK」呼叫這支 Callable Function（自動帶身分，
 * 不可偽造），Function 端把事件組成 cardsV2 卡片，POST 到 Google Chat incoming
 * webhook 推到老師（開發者）的手機。
 *
 * 🔐 webhook 網址 = 發文金鑰，絕不寫進原始碼 / 公開 repo。
 *    2026-12-25 起依小工具通知規範，改送「小工具專屬聊天室」，
 *    存在 Cloud Functions 的 Secret（Secret Manager）：
 *      firebase functions:secrets:set SMALL_TOOLS_CHAT_WEBHOOK_URL
 *
 * 部署（需 Blaze 方案）：這個 Firebase 專案和「剛好學」共用，一定要「點名」要部署的函式。
 *      FUNCTIONS_DISCOVERY_TIMEOUT=60 firebase deploy \
 *        --only functions:notifyUsage,functions:dailyUsageDigest,functions:scheduledFirestoreExport,functions:pruneSyncSnapshots \
 *        --project class-4719f --account cagooo@gmail.com
 *    🚫 不可以只寫 `--only functions`：Firebase 會把這份程式裡沒有的函式當成要刪除，
 *       剛好學的 callGemini 會被刪掉（細節見 repo 根目錄的 CLAUDE.md）。
 *
 * 誰可以呼叫：前端有沒有登入都會呼叫（訪客造訪數、登入前發生的錯誤都靠它），所以不能直接
 * 拒絕未登入的呼叫。防洗版靠三層：每個身分每天的上限、沒登入 Google 的訪客另外共用一個
 * 全站額度池、送到 Chat 前把內容裡的標籤與連結處理掉（chat-safe.js）。
 *
 * 區域固定 asia-east1（台灣最近），前端呼叫端也要用同一區域。
 */

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineSecret } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const {
  PET_EVENT_META,
  PET_EVENT_TYPES,
  normalizePetData,
  petEventSummary,
} = require('./pet-notification');
const {
  appLabel,
  buildDigestPayload,
  canonicalizeFeatureStats,
  isExpectedSyncWait,
  isRecoverableOfflineSync,
  isStudentWrongClassroomCode,
  isSyncConflictEvent,
  readAllPages,
  resolveSourceApp,
  selectDigestEvents,
  summarizeEvents,
  withSourceApp,
} = require('./digest-summary');
const { redactEventData, redactLegacyStudentNames } = require('./privacy-redact');
const { defangLinks, neutralizeMarkup } = require('./chat-safe');
const { dumpTree, buildDump, verifyDump } = require('./purge-backup');
const { KEEP_DAYS, groupSnapshotParts, planClassPrune } = require('./snapshot-prune');
const { backupCollectionIds } = require('./backup-collections');

admin.initializeApp();

const SMALL_TOOLS_CHAT_WEBHOOK_URL = defineSecret('SMALL_TOOLS_CHAT_WEBHOOK_URL');

const REGION = 'asia-east1';

// 事件樣式對照（標題 emoji + 中文）
const EVENT_META = {
  session_start:   { emoji: '👋', title: '有老師開始使用班級小管家' },
  login:           { emoji: '🔐', title: '老師登入使用' },
  login_new:       { emoji: '🎉', title: '新老師註冊加入！' },
  class_create:    { emoji: '🏫', title: '建立了新班級' },
  feature_summary: { emoji: '📊', title: '功能使用統計彙整' },
  data_action:     { emoji: '⚙️', title: '重大資料操作' },
  error:           { emoji: '🐞', title: '系統發生錯誤' },
  sync_conflict:  { emoji: '⚠️', title: '雲端同步衝突提醒' },
  sync_upgrade:   { emoji: '🔄', title: '舊版雲端資料已自動升級' },   // 只進每日戰報，不即時推播
  // 剛好學才會送的四種事件：只留底給每日戰報統計，不即時推播。
  // 以前這裡沒有列，事件被當成「不認得的型別」直接丟掉，戰報的剛好學區塊一直少算（2026-11-23 全站檢測）。
  create:          { emoji: '🏫', title: '老師開了一間教室' },
  feature:         { emoji: '🧩', title: '使用了課堂功能' },
  ai_api:          { emoji: '🤖', title: '使用了 AI 功能' },
  class_end:       { emoji: '🔔', title: '下課（課堂統計）' },
  ...PET_EVENT_META,
};

/** 從 Auth token 取出可辨識的身分字串（Google 登入有 email / 姓名；匿名則標示訪客） */
function identityOf(auth) {
  const token = (auth && auth.token) || {};
  const provider = (token.firebase && token.firebase.sign_in_provider) || '';
  const name = token.name || '';
  const email = token.email || '';
  if (email || name) {
    return { label: [name, email].filter(Boolean).join(' · '), email, name, anonymous: false };
  }
  return { label: provider === 'anonymous' ? '匿名訪客 👤' : '未知使用者 👤', email: '', name: '', anonymous: true };
}

/** 安全裁切字串 */
function clip(s, n) {
  return String(s == null ? '' : s).slice(0, n);
}

/** 由 User-Agent 推出可讀的「裝置／瀏覽器」標籤。錯誤卡片與後台錯誤紀錄共用。 */
function deviceLabel(ua) {
  const s = String(ua || '');
  if (!s) return '未知裝置';
  let device = '未知裝置';
  if (s.includes('iPad')) device = 'iPad';
  else if (s.includes('iPhone')) device = 'iPhone';
  else if (s.includes('Macintosh')) device = 'Mac';
  else if (s.includes('Windows')) device = 'Windows';
  else if (s.includes('Android')) device = 'Android';

  let browser = '未知瀏覽器';
  if (s.includes('Edg/')) browser = 'Edge';
  else if (s.includes('Chrome/')) browser = 'Chrome';
  else if (s.includes('Safari/') && !s.includes('Chrome/')) browser = 'Safari';
  else if (s.includes('Firefox/')) browser = 'Firefox';

  return device + ' / ' + browser;
}

/** 組 cardsV2 卡片 */
function buildCard(type, data, who) {
  const meta = type === 'error' && data.feature === 'pet'
    ? { emoji: '🚨', title: '寵物系統操作失敗' }
    : (EVENT_META[type] || { emoji: '🔔', title: '使用事件' });
  
  // 基礎資訊區塊 (使用者 & 時間)
  let timeText = '';
  try {
    const d = data.ts ? new Date(data.ts) : new Date();
    timeText = d.toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false });
  } catch (e) { timeText = clip(data.ts, 40); }

  const baseSection = {
    widgets: [
      { decoratedText: { topLabel: '使用者', text: who.label, wrapText: true } },
      { decoratedText: { topLabel: '時間', text: timeText, wrapText: true } }
    ]
  };
  // 沒登入 Google 的訪客，身分和內容都沒辦法查證：提醒看通知的人不要照著內容去點連結。
  if (type === 'error' && who.anonymous) {
    baseSection.widgets.push({
      decoratedText: { topLabel: '提醒', text: '訪客送出的內容未經驗證，請勿點擊其中的連結', wrapText: true },
    });
  }

  // 詳細內容區塊
  const contentWidgets = [];

  if (type === 'login' || type === 'login_new') {
    if (type === 'login_new') {
      contentWidgets.push({
        decoratedText: {
          topLabel: '註冊狀態',
          text: '🎉 恭喜！這是該帳號首次完成 Google 登入註冊。',
          wrapText: true
        }
      });
    } else {
      contentWidgets.push({
        decoratedText: {
          topLabel: '登入狀態',
          text: '🔐 已成功完成 Google 帳號驗證。',
          wrapText: true
        }
      });
    }
  }

  if (type === 'class_create' && data.className) {
    contentWidgets.push({
      decoratedText: {
        topLabel: '新班級名稱',
        text: clip(data.className, 80),
        wrapText: true
      }
    });
  }

  if (type === 'feature_summary' && data.stats) {
    const statsLines = [];
    for (const label in data.stats) {
      statsLines.push(`• ${label}: ${data.stats[label]} 次`);
    }
    contentWidgets.push({
      decoratedText: {
        topLabel: `功能點擊累計 (${data.date || ''})`,
        text: statsLines.join('\n') || '無使用記錄',
        wrapText: true
      }
    });
  }

  if (type === 'data_action') {
    contentWidgets.push({
      decoratedText: {
        topLabel: '操作類型',
        text: clip(data.action, 80),
        wrapText: true
      }
    });
    if (data.details) {
      contentWidgets.push({
        decoratedText: {
          topLabel: '詳細描述',
          text: clip(data.details, 300),
          wrapText: true
        }
      });
    }
  }

  if (type === 'sync_conflict') {
    if (data.className || data.classId) {
      contentWidgets.push({
        decoratedText: {
          topLabel: '班級',
          text: [data.className, data.classId && `（${clip(data.classId, 80)}）`].filter(Boolean).join(' '),
          wrapText: true,
        },
      });
    }
    contentWidgets.push({
      decoratedText: {
        topLabel: '同步狀態',
        text: clip(data.message || '雲端版本與本機資料不同，已暫停上傳並保留本機資料。', 300),
        wrapText: true,
      },
    });
    contentWidgets.push({
      decoratedText: {
        topLabel: '建議處理',
        text: '請在班級小管家下載本機與雲端備份，確認後選擇要保留的版本。',
        wrapText: true,
      },
    });
  }

  if (PET_EVENT_TYPES.has(type)) {
    const pet = normalizePetData(data);
    if (pet.className || pet.classId) {
      contentWidgets.push({
        decoratedText: {
          topLabel: '班級',
          text: [pet.className, pet.classId && `（${pet.classId}）`].filter(Boolean).join(' '),
          wrapText: true,
        },
      });
    }
    contentWidgets.push({
      decoratedText: {
        topLabel: '寵物事件',
        text: petEventSummary(type, pet),
        wrapText: true,
      },
    });
    const numeric = [
      pet.points != null && `分數 ${pet.points >= 0 ? '+' : ''}${pet.points}`,
      pet.xp != null && `成長 ${pet.xp >= 0 ? '+' : ''}${pet.xp}`,
      pet.coins != null && `金幣 ${pet.coins >= 0 ? '+' : ''}${pet.coins}`,
      pet.cost != null && `價格 ${pet.cost}`,
    ].filter(Boolean);
    if (numeric.length) {
      contentWidgets.push({
        decoratedText: { topLabel: '數值', text: numeric.join(' · '), wrapText: true },
      });
    }
    if (pet.reason || pet.action || pet.productName) {
      contentWidgets.push({
        decoratedText: {
          topLabel: '操作說明',
          text: clip(pet.reason || pet.action || pet.productName, 120),
          wrapText: true,
        },
      });
    }
  }

  if (type === 'error') {
    contentWidgets.push({
      decoratedText: {
        topLabel: '錯誤訊息',
        text: clip(data.message, 300),
        wrapText: true
      }
    });
    if (data.context) {
      contentWidgets.push({
        decoratedText: {
          topLabel: '發生位置',
          text: clip(data.context, 160),
          wrapText: true
        }
      });
    }
    // 通報不帶學生姓名，改用「班級＋座號」定位問題。
    if (data.className || data.classId) {
      contentWidgets.push({
        decoratedText: {
          topLabel: '班級',
          text: [clip(data.className, 80), data.classId && `（${clip(data.classId, 80)}）`].filter(Boolean).join(' '),
          wrapText: true,
        },
      });
    }
    if (data.feature === 'pet' || data.petAction) {
      contentWidgets.push({
        decoratedText: {
          topLabel: '功能／操作',
          text: ['班級寵物', data.petAction || data.operation].filter(Boolean).join(' · '),
          wrapText: true,
        },
      });
    }
    if (data.url) {
      contentWidgets.push({
        decoratedText: {
          topLabel: '當前網址',
          text: clip(data.url, 250),
          wrapText: true
        }
      });
    }
    if (data.ua) {
      let device = '未知裝置';
      const ua = String(data.ua);   // 呼叫端送物件進來時 includes 會丟例外，整則通報就送不出去
      if (ua.includes('iPad')) device = 'iPad 📱';
      else if (ua.includes('iPhone')) device = 'iPhone 📱';
      else if (ua.includes('Macintosh')) device = 'Mac 💻';
      else if (ua.includes('Windows')) device = 'Windows 💻';
      else if (ua.includes('Android')) device = 'Android 📱';
      
      let browser = '未知瀏覽器';
      if (ua.includes('Edg/')) browser = 'Edge';
      else if (ua.includes('Chrome/')) browser = 'Chrome';
      else if (ua.includes('Safari/') && !ua.includes('Chrome/')) browser = 'Safari';
      else if (ua.includes('Firefox/')) browser = 'Firefox';

      contentWidgets.push({
        decoratedText: {
          topLabel: '執行環境',
          text: `${device} / ${browser}`,
          wrapText: true
        }
      });
    }
  }

  const sections = [baseSection];
  if (contentWidgets.length > 0) {
    sections.push({
      header: '事件詳情',
      widgets: contentWidgets
    });
  }

  // 產生推播通知的純文字摘要，避免手機上只顯示「傳送了一個附件檔案給你」
  let notificationText = `${meta.emoji} ${meta.title}`;
  if (who.label) {
    notificationText += ` (${who.label})`;
  }
  if (type === 'class_create' && data.className) {
    notificationText += `\n🏫 班級名稱: ${clip(data.className, 80)}`;
  } else if (type === 'data_action') {
    notificationText += `\n⚙️ 操作: ${clip(data.action, 80)}`;
    if (data.details) {
      notificationText += ` - ${clip(data.details, 100)}`;
    }
  } else if (PET_EVENT_TYPES.has(type)) {
    notificationText += `\n${petEventSummary(type, normalizePetData(data))}`;
  } else if (type === 'sync_conflict') {
    notificationText += `\n⚠️ 同步提醒: ${clip(data.message || '雲端版本與本機資料不同，請比較後再選擇。', 150)}`;
  } else if (type === 'error' && data.message) {
    notificationText += `\n${data.feature === 'pet' ? '🚨 寵物錯誤' : '🐞 錯誤'}: ${clip(data.message, 150)}`;
  } else if (type === 'feature_summary' && data.stats) {
    const statsLines = [];
    for (const label in data.stats) {
      statsLines.push(`${label}: ${data.stats[label]}次`);
    }
    if (statsLines.length > 0) {
      notificationText += `\n📊 使用摘要: ${statsLines.join(', ')}`;
    }
  }

  return {
    text: notificationText,
    cardsV2: [{
      cardId: 'usage-' + Date.now(),
      card: {
        header: { 
          title: meta.emoji + ' ' + meta.title, 
          subtitle: '班級小管家 · 使用情形' 
        },
        sections: sections,
      },
    }],
  };
}

// ─────────────────────────────────────────────────────────────
// 📥 事件留底（_usageEvents）與 🔕 通知分流
//
// v3.13.0 起，notifyUsage 的職責拆成兩件事：
//   ① 留底：所有事件一律寫進 Firestore `_usageEvents`，供維運後台查歷史、
//      算趨勢，也是每日戰報（dailyUsageDigest）的資料來源。
//   ② 打擾：只有「值得馬上看一眼」的事件才即時推 Google Chat。
//
// 這麼拆是因為老師越來越多之後，「有老師來了 / 有老師登入了」這類日常事件
// 會隨老師數線性成長把手機洗版，但它們的價值是「趨勢」而不是「單筆」——
// 適合被彙整進每天一則的戰報，而不是逐筆震動。
//
// ⏳ TTL：每筆事件都寫 `expireAt`，需在 Firebase Console →
//    Firestore → TTL 為 `_usageEvents` 與 `_usageRateLimits` 兩個 collection
//    的 `expireAt` 欄位各建立一條 TTL 政策，過期文件才會自動清掉。
//    （沒建政策也不會壞，只是舊資料不會自動消失。）
// ─────────────────────────────────────────────────────────────

const EVENT_LOG_COLLECTION = '_usageEvents';
const EVENT_RETENTION_DAYS = 180;

// 只有真正需要立即處理的錯誤才推 Google Chat；成功活動（含寵物）
// 一律留底，交給每日戰報彙整，避免每次孵化／升級都造成手機噪音。
const INSTANT_PUSH_TYPES = new Set([
  'error',
]);

// 剛好學才會送的事件：只留底（欄位見 logUsageEvent），戰報的剛好學區塊統計用
const AKAILAO_LOG_ONLY_TYPES = new Set(['create', 'feature', 'ai_api', 'class_end']);

// 每個身分每日上限：error 推播 5 則（沿用舊規則）、事件留底 200 筆（防呆用）。
const MAX_ERROR_PUSH_PER_DAY = 5;
const MAX_EVENTS_PER_DAY = 300;

/** 取台北時區的 YYYY-MM-DD（做為事件的日期分桶鍵）。 */
function taipeiDay(d) {
  return (d || new Date()).toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' });
}

/** 依保留天數算出 TTL 到期時間。 */
function expiryTimestamp() {
  return admin.firestore.Timestamp.fromMillis(
    Date.now() + EVENT_RETENTION_DAYS * 24 * 60 * 60 * 1000
  );
}

/**
 * 單一交易同時處理兩種配額，避免每次呼叫多開一次交易：
 *   - log ：今日事件留底是否還有額度（所有型別共用 MAX_EVENTS_PER_DAY）
 *   - push：error 事件今日是否還能推 Chat（MAX_ERROR_PUSH_PER_DAY）
 *
 * 前端 usage-notify.js 的節流只在前端生效，若有人繞過前端直接呼叫這支
 * callable，那些節流形同虛設；這裡在伺服端再把關一次。
 *
 * 訪客額度池（untrusted＝沒有登入 Google：匿名帳號或完全沒登入）：
 *   匿名帳號誰都能開、要開幾個就開幾個，如果只算「每個身分 5 則」，換一個帳號就多 5 則，
 *   等於沒有上限。所以匿名帳號除了自己的額度，還要從「全站訪客共用的池子」扣：
 *   分成 POOL_SHARDS 份（避免大家搶同一筆文件），合計每天最多推 30 則、留底 10000 筆。
 *   完全沒登入的呼叫本來就共用 no-auth 這一筆（每天 5 則／300 筆），不必再進池子。
 *   已登入 Google 的老師不受池子影響，訪客被洗版時老師的錯誤通報照常送得出來。
 *
 * 配額檢查本身出錯時：已登入 Google 的老師照舊全部放行（限流機制自己壞掉不能吞掉真正的
 * 錯誤通報）；訪客只留底、不推播——有人同時送大量請求把交易擠爆時，不能變成無上限推播。
 */
async function checkQuota(uid, isError, untrusted) {
  const key = uid || 'no-auth';
  const day = taipeiDay();
  const limits = admin.firestore().collection('_usageRateLimits');
  const ref = limits.doc(`${key}_${day}`);
  const poolRef = uid && untrusted ? limits.doc(`guest-pool-${poolShard(uid)}_${day}`) : null;
  try {
    return await admin.firestore().runTransaction(async (tx) => {
      // 交易裡要先讀完再寫
      const snap = await tx.get(ref);
      const poolSnap = poolRef ? await tx.get(poolRef) : null;
      const d = snap.exists ? (snap.data() || {}) : {};
      const pool = poolSnap && poolSnap.exists ? (poolSnap.data() || {}) : {};
      const total = d.total || 0;
      // 舊版欄位叫 count（只算 error），保留相容避免升級當天配額被重置
      const errors = (d.errors != null ? d.errors : d.count) || 0;
      const poolTotal = pool.total || 0;
      const poolErrors = pool.errors || 0;

      const canLog = total < MAX_EVENTS_PER_DAY && (!poolRef || poolTotal < POOL_EVENTS_PER_SHARD);
      const canPush = !isError
        || (errors < MAX_ERROR_PUSH_PER_DAY && (!poolRef || poolErrors < POOL_ERROR_PUSH_PER_SHARD));

      const stamp = {
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: expiryTimestamp(),
      };
      const patch = { ...stamp };
      if (canLog) patch.total = total + 1;
      if (isError && canPush) patch.errors = errors + 1;
      tx.set(ref, patch, { merge: true });

      if (poolRef && (canLog || (isError && canPush))) {
        const poolPatch = { ...stamp };
        if (canLog) poolPatch.total = poolTotal + 1;
        if (isError && canPush) poolPatch.errors = poolErrors + 1;
        tx.set(poolRef, poolPatch, { merge: true });
      }

      return { log: canLog, push: canPush };
    });
  } catch (e) {
    logger.error('[Quota] 配額檢查失敗' + (untrusted ? '，訪客只留底不推播' : '，預設放行'), e);
    return { log: true, push: !untrusted };
  }
}

// 訪客額度池：分 10 份，每份每天最多推 3 則、留底 1000 筆（合計 30 則／10000 筆）
const POOL_SHARDS = 10;
const POOL_ERROR_PUSH_PER_SHARD = 3;
const POOL_EVENTS_PER_SHARD = 1000;

/** 這個身分用哪一份池子（同一個身分固定同一份）。 */
function poolShard(key) {
  let hash = 0;
  for (const ch of String(key)) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  return hash % POOL_SHARDS;
}

/** 文件編號裡只留英數、底線、連字號（斜線會變成寫進子集合）。 */
function safeIdPart(value, fallback) {
  return String(value || fallback).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
}

/**
 * 功能統計是「某一天的累計值」，日期由前端帶上來。只接受最近 30 天內（含明天，容許時區差）
 * 格式正確的日期，其餘一律記在今天：不讓人把統計灌進任意日期。
 */
function summaryDay(claimed) {
  const today = taipeiDay();
  const text = String(claimed || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return today;
  const oldest = taipeiDay(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000));
  const newest = taipeiDay(new Date(Date.now() + 24 * 60 * 60 * 1000));
  return text >= oldest && text <= newest ? text : today;
}

/**
 * 把事件寫進 `_usageEvents` 留底。
 *
 * feature_summary 用「日期 + 使用者 + 裝置」組成固定 doc id，讓同一台裝置
 * 同一天的多次回報是「覆寫」而不是「累加」——前端送的是當日累計值，
 * 覆寫才不會把數字重複灌大。其餘事件用自動 id。
 *
 * 留底失敗絕不影響推播（整支包在 try/catch 裡）。
 */
async function logUsageEvent(eventType, data, who, uid) {
  try {
    const db = admin.firestore();
    const day = eventType === 'feature_summary' && data.date
      ? summaryDay(data.date)
      : taipeiDay();

    const doc = {
      type: eventType,
      // 來源系統（班級小管家／剛好學）：戰報分開計、後台錯誤清單可辨識
      app: resolveSourceApp({ ...data, type: eventType }),
      day,
      uid: uid || '',
      email: who.email || '',
      name: who.name || '',
      label: who.label || '',
      anonymous: !!who.anonymous,
      ts: data.ts ? String(data.ts).slice(0, 40) : new Date().toISOString(),
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      expireAt: expiryTimestamp(),
    };

    if (eventType === 'class_create') {
      doc.className = clip(data.className, 80);
      if (data.classId) doc.classId = clip(data.classId, 80);
    }
    if (eventType === 'data_action') {
      doc.action = clip(data.action, 80);
      doc.details = clip(data.details, 300);
    }
    if (eventType === 'sync_upgrade') {
      doc.classId = clip(data.classId, 80);
      doc.className = clip(data.className, 80);
      doc.students = Number.isSafeInteger(Number(data.students)) ? Number(data.students) : 0;
    }
    if (eventType === 'sync_conflict') {
      doc.message = clip(data.message, 300);
      doc.context = clip(data.context, 160);
      doc.classId = clip(data.classId, 80);
      doc.className = clip(data.className, 80);
      doc.operation = clip(data.operation || 'cloud_sync', 120);
      doc.failureStage = 'sync-conflict';
      doc.source = clip(data.source || 'unknown', 40);
      doc.notify = data.notify === true;
      if (data.feature) doc.feature = clip(data.feature, 40);
    }
    if (PET_EVENT_TYPES.has(eventType)) {
      Object.assign(doc, normalizePetData(data));
    }
    if (eventType === 'error') {
      doc.message = clip(data.message, 300);
      doc.context = clip(data.context, 160);
      doc.url = clip(data.url, 250);
      doc.ua = clip(data.ua, 250);
      if (data.feature) doc.feature = clip(data.feature, 40);
      if (data.operation || data.petAction) doc.operation = clip(data.operation || data.petAction, 120);
      if (data.classId) doc.classId = clip(data.classId, 80);
      if (data.className) doc.className = clip(data.className, 80);
      if (data.failureStage) doc.failureStage = clip(data.failureStage, 80);
    }
    if (eventType === 'feature_summary') {
      const raw = data.stats || {};
      // 新舊前端可能送出不同名稱；寫入時先合併，摘要彙整也會再次正規化歷史資料。
      doc.stats = canonicalizeFeatureStats(raw);
      doc.deviceId = clip(data.deviceId, 40);
    }

    // 剛好學的四種事件：只留戰報要統計的欄位，長度一律裁切
    if (AKAILAO_LOG_ONLY_TYPES.has(eventType)) {
      const count = (value, max) => {
        const n = Math.round(Number(value));
        return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : 0;
      };
      if (data.classroom) doc.classroom = clip(data.classroom, 40);
      if (data.role) doc.role = clip(data.role, 20);
      if (eventType === 'feature' || eventType === 'ai_api') {
        doc.feature = clip(data.feature, 40);
        doc.label = clip(data.label || data.feature, 40);
      }
      if (eventType === 'ai_api' && data.keyType) doc.keyType = clip(data.keyType, 30);
      if (eventType === 'class_end') {
        doc.studentCount = count(data.studentCount, 500);
        if (data.durationMin != null) doc.durationMin = count(data.durationMin, 1440);
      }
    }

    if (eventType === 'feature_summary') {
      // 當日累計值，同裝置重送要覆寫而不是累加
      const device = safeIdPart(doc.deviceId, 'unknown');
      const id = `feat_${day}_${safeIdPart(uid, 'anon')}_${device}`;
      await db.collection(EVENT_LOG_COLLECTION).doc(id).set(doc, { merge: true });
      return 'ok';
    }

    if (eventType === 'sync_upgrade') {
      // 同一帳號同一班級只會升級一次；固定文件鍵讓重送不重複計數。
      const safe = (value, fallback) => String(value || fallback).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
      await db.collection(EVENT_LOG_COLLECTION).doc(`upg_${safe(uid, 'anon')}_${safe(data.classId, 'default')}`).set(doc, { merge: true });
      return 'ok';
    }

    if (eventType === 'sync_conflict') {
      // 同一帳號同一天同一班級只留一筆衝突摘要。多個分頁可能同時
      // 發現同一個 CAS 競速，固定文件鍵可避免每日戰報也被重複灌大。
      const safe = (value, fallback) => String(value || fallback)
        .replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
      const id = `sync_${day}_${safe(uid, 'anon')}_${safe(data.classId, 'default')}`;
      await db.collection(EVENT_LOG_COLLECTION).doc(id).set(doc, { merge: true });
      return 'ok';
    }

    // 冪等：前端佇列是「送出成功才移除」，若在回應回來前頁面就 reload
    // （建立班級後一定會 reload），事件會留在佇列並於重載後再送一次。
    // 用前端產生的 eventId 當文件鍵，重送那筆 create() 會撞到 ALREADY_EXISTS，
    // 據此判定重複——不重複留底，呼叫端也據此不重複推播。
    const eventId = String(data.eventId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60);
    if (eventId) {
      try {
        await db.collection(EVENT_LOG_COLLECTION).doc(`evt_${eventId}`).create(doc);
        return 'ok';
      } catch (e) {
        if (e && (e.code === 6 || /ALREADY_EXISTS/i.test(String(e.message || '')))) {
          logger.info('[EventLog] 重複事件，略過', { eventId, type: eventType });
          return 'duplicate';
        }
        throw e;
      }
    }

    await db.collection(EVENT_LOG_COLLECTION).add(doc);
    return 'ok';
  } catch (e) {
    logger.error('[EventLog] 事件留底失敗（不影響通知）', e);
    return 'error';
  }
}

/** 送一則訊息到 Google Chat webhook；回傳是否成功。 */
async function postToChat(webhook, payload) {
  try {
    const resp = await fetch(webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      // 內容裡的角括號一律換成全形，Chat 不會把它當成標籤或連結（見 chat-safe.js）
      body: JSON.stringify(neutralizeMarkup(payload)),
    });
    const body = await resp.text().catch(() => '');
    if (!resp.ok) {
      logger.error('Google Chat 回應非 200', { status: resp.status, body: body.slice(0, 200) });
      return false;
    }
    let messageName = '';
    try {
      const parsed = body ? JSON.parse(body) : null;
      if (parsed && typeof parsed.name === 'string') messageName = parsed.name.slice(0, 120);
    } catch (_) { /* 測試或非 JSON 回應略過 */ }
    logger.info(
      messageName ? `Google Chat 通知已送出 message=${messageName}` : 'Google Chat 通知已送出',
      messageName ? { chatMessage: messageName } : {}
    );
    return true;
  } catch (err) {
    logger.error('推送 Google Chat 失敗', err);
    return false;
  }
}

exports.notifyUsage = onCall(
  { region: REGION, secrets: [SMALL_TOOLS_CHAT_WEBHOOK_URL], cors: true, maxInstances: 5 },
  async (request) => {
    // 尚未更新的舊版頁面會把學生姓名寫進錯誤情境；留底與推播前先遮蔽。
    const data = redactEventData(request.data);
    const type = String(data.type || '').trim();

    // 舊頁面暫存的登入／離線提示不消耗錯誤配額，也不推播。
    if (isExpectedSyncWait({ ...data, type })) {
      return { ok: true, pushed: false, reason: 'expected-sync-wait' };
    }
    let eventType = type;
    if (type === 'login' && data.isNewUser) {
      eventType = 'login_new';
    }
    // 舊版前端會把同步衝突送成 pet error。後端保留相容轉換，避免
    // 尚未更新頁面的老師仍收到「寵物系統操作失敗」的誤導通知。
    // 也辨識舊版錯誤文字，讓尚未更新頁面的分頁不會繞過 digest-only
    // 分流而再次洗版 webhook。
    const legacySyncConflict = /另一台裝置已更新此班|資料已在其他分頁或同步中更新|雲端同步衝突/.test(String(data.message || ''));
    if (type === 'error' && (String(data.failureStage || '') === 'sync-conflict' || legacySyncConflict)) {
      eventType = 'sync_conflict';
    }

    if (!EVENT_META[eventType]) {
      return { ok: false, reason: 'unknown-type' };
    }

    const uid = (request.auth && request.auth.uid) || '';
    const who = identityOf(request.auth);
    const isError = eventType === 'error';
    const recoverableOfflineSync = isRecoverableOfflineSync({ ...data, type: eventType });
    // 剛好學學生打錯教室代碼（或老師還沒開課）：不是系統故障，只留底給每日戰報另列一行，不即時推 Chat。
    const studentWrongCode = isError && isStudentWrongClassroomCode(data);

    // 離線事件、學生打錯代碼仍留底，但不消耗真正錯誤的每日推播額度。
    // who.anonymous＝沒有登入 Google（匿名帳號或完全沒登入）：身分無法查證，另受訪客額度池限制
    const quota = await checkQuota(uid, isError && !recoverableOfflineSync && !studentWrongCode, who.anonymous);

    // ① 留底（所有型別，含不推播的日常事件）
    let logStatus = 'skipped';
    if (quota.log) {
      logStatus = await logUsageEvent(eventType, data, who, uid);
    } else {
      logger.warn('[Quota] 今日事件留底配額已用盡，略過', { uid: uid || 'no-auth', type: eventType });
    }

    // 同一筆事件重送：已經留底也推播過了，這次什麼都不做
    if (logStatus === 'duplicate') {
      return { ok: true, duplicate: true, pushed: false };
    }

    if (recoverableOfflineSync) {
      return { ok: true, logged: quota.log, pushed: false, reason: 'recoverable-offline-sync' };
    }
    if (studentWrongCode) {
      return { ok: true, logged: quota.log, pushed: false, reason: 'student-wrong-code' };
    }

    // ② 打擾：只有真正錯誤才即時推 Chat；成功事件交給每日戰報。
    // 同步衝突只有在新版前端確認為跨裝置競速時才即時提醒；同源分頁
    // 的競速只留底，避免老師收到沒有行動價值的 webhook 噪音。
    const actionableSyncConflict = eventType === 'sync_conflict' && data.notify === true;
    if (!INSTANT_PUSH_TYPES.has(eventType) && !actionableSyncConflict) {
      return { ok: true, logged: quota.log, pushed: false, reason: 'digest-only' };
    }
    if (isError && !quota.push) {
      logger.warn('[Quota] 今日 error 推播配額已用盡，只留底不推播', { uid: uid || 'no-auth' });
      return { ok: true, logged: quota.log, pushed: false, throttled: true };
    }

    const webhook = (SMALL_TOOLS_CHAT_WEBHOOK_URL.value() || '').trim();
    if (!webhook) {
      logger.warn('SMALL_TOOLS_CHAT_WEBHOOK_URL 尚未設定');
      return { ok: true, logged: quota.log, pushed: false, reason: 'no-webhook' };
    }

    // 標上來源系統：剛好學也共用這支函式，不標的話一律看起來像班級小管家
    const app = resolveSourceApp({ ...data, type: eventType });
    // 訪客送來的內容，網址不讓 Chat 自動變成可以點的連結
    const card = who.anonymous ? defangLinks(buildCard(eventType, data, who)) : buildCard(eventType, data, who);
    const pushed = await postToChat(webhook, withSourceApp(card, app));
    return { ok: true, logged: quota.log, pushed };
  }
);

// 戰報純函式集中在 digest-summary.js，供排程與回歸檢查共用。

// 備份狀態存放處。每日備份寫入、每日戰報讀出，讓戰報能報「備份還活著」。
const BACKUP_STATUS_PATH = { col: '_systemStatus', doc: 'lastBackup' };

/**
 * 推一則系統警報到 Google Chat。
 *
 * ⚠️ 只在「真的出事」時呼叫。日常成功一律靜默——每天報一次「備份成功」
 * 正是 v3.13.0 花力氣消滅掉的那種噪音；沒消息就是好消息，狀態改由
 * 每日戰報帶一行出來。
 */
async function pushSystemAlert(webhook, title, lines) {
  if (!webhook) return false;
  const label = appLabel('class');
  const text = '⚠️ 【' + label + '】' + title + '\n' + lines.join('\n');
  return postToChat(webhook, {
    text,
    cardsV2: [{
      cardId: 'alert-' + Date.now(),
      card: {
        header: { title: '⚠️ ' + title + '｜' + label, subtitle: label + ' · 系統警報' },
        sections: [{
          widgets: [{ decoratedText: { topLabel: '詳細', text: lines.join('\n'), wrapText: true } }],
        }],
      },
    }],
  });
}

/**
 * 📈 每日戰報 (dailyUsageDigest)：每天 21:00（台北）把當天累積的 `_usageEvents`
 * 彙整成「一則」Google Chat 卡片，取代原本每位老師每天好幾則的零碎通知。
 *
 * 設計取捨：
 *   - 當天完全沒有任何事件（寒暑假、假日）就靜靜不送，不製造「今天沒人使用」的噪音。
 *   - 昨天的 feature 統計若今天才補送到，會落在昨天的日期桶裡，不會混進今天的戰報；
 *     代價是那份補送統計不會再被戰報播報一次（後台歷史仍查得到）。
 */
exports.dailyUsageDigest = onSchedule(
  {
    schedule: 'every day 21:00',
    timeZone: 'Asia/Taipei',
    region: REGION,
    secrets: [SMALL_TOOLS_CHAT_WEBHOOK_URL],
    memory: '256MiB',
    timeoutSeconds: 120,
  },
  async () => {
    const webhook = (SMALL_TOOLS_CHAT_WEBHOOK_URL.value() || '').trim();
    if (!webhook) {
      logger.warn('[Digest] SMALL_TOOLS_CHAT_WEBHOOK_URL 尚未設定，略過每日戰報');
      return;
    }

    const day = taipeiDay();
    const yesterday = taipeiDay(new Date(Date.now() - 86400000));
    // 分頁讀完（以前一次最多 3000 筆、超過就默默截斷）；昨天 21:00 以後的事件也要算進來（v3.74.4）
    const byDay = (d) => admin.firestore().collection(EVENT_LOG_COLLECTION)
      .where('day', '==', d).orderBy(admin.firestore.FieldPath.documentId());
    const [todayRead, yesterdayRead] = await Promise.all([readAllPages(byDay(day), 1000, 20000), readAllPages(byDay(yesterday), 1000, 20000)]);
    const toEvent = (doc) => ({ ...(doc.data() || {}), _documentId: doc.id });
    const events = selectDigestEvents(todayRead.docs.map(toEvent), yesterdayRead.docs.map(toEvent), day, yesterday);
    const truncated = todayRead.truncated || yesterdayRead.truncated;

    if (!events.length) {
      logger.info(`[Digest] ${day} 無任何使用事件，靜默略過`);
      return;
    }

    // 備份狀態：只有今天的才算數，隔夜的舊紀錄不能當成「今天備份成功」
    let backup = null;
    try {
      const bs = await admin.firestore()
        .collection(BACKUP_STATUS_PATH.col).doc(BACKUP_STATUS_PATH.doc).get();
      const bd = bs.exists ? bs.data() : null;
      if (bd && bd.day === day) backup = bd;
    } catch (e) {
      logger.warn('[Digest] 讀取備份狀態失敗', e);
    }

    // 舊快照清理狀態：同樣只認今天的紀錄
    let prune = null;
    try {
      const ps = await admin.firestore()
        .collection(SNAPSHOT_PRUNE_STATUS_PATH.col).doc(SNAPSHOT_PRUNE_STATUS_PATH.doc).get();
      const pd = ps.exists ? ps.data() : null;
      if (pd && pd.day === day) prune = pd;
    } catch (e) {
      logger.warn('[Digest] 讀取舊快照清理狀態失敗', e);
    }

    const sum = summarizeEvents(events);
    const dateLabel = new Date().toLocaleDateString('zh-TW', {
      timeZone: 'Asia/Taipei', month: '2-digit', day: '2-digit', weekday: 'short',
    });

    const ok = await postToChat(webhook, buildDigestPayload(day, dateLabel, sum, backup, prune));
    logger.info(`[Digest] ${day} 戰報${ok ? '已送出' : '送出失敗'}`, {
      events: events.length, activeTeachers: sum.activeTeachers, errors: sum.errors.length, truncated,
    });
    if (truncated) logger.warn(`[Digest] ${day} 事件超過讀取上限，戰報只統計了前 20000 筆`);
  }
);

/**
 * 雲端定期備份 (R-D2)：排程 Firestore 匯出，每天清晨台北時間 04:00 執行。
 *
 * 匯出目的地：`gs://<projectId>-firestore-backups/firestore_backups/<日期>`。
 *
 * ⚠️ 不能用 `admin.storage().bucket()` 拿預設桶：這個專案**沒有**啟用
 *    Firebase Storage，預設桶根本不存在，舊寫法會每天默默失敗。
 *    另外 Firestore 匯出要求備份桶與資料庫**同區域**（本專案都是 asia-east1）。
 *
 * 前置作業（已於 2026-09-03 完成，重建專案時要重做）：
 *   1. 建桶：gcloud storage buckets create gs://class-4719f-firestore-backups
 *              --location=asia-east1 --uniform-bucket-level-access
 *   2. 生命週期（2026-12-10 起）：firestore_backups/ 每日備份 14 天自動刪除（避免儲存費無限累積）；
 *      deleted_leftovers/ 刪除班級前留的備份保留 365 天
 *   3. 授權服務帳號 528903484088-compute@developer.gserviceaccount.com：
 *      - 專案層：roles/datastore.importExportAdmin
 *      - 備份桶：roles/storage.objectAdmin
 */
exports.scheduledFirestoreExport = onSchedule(
  {
    schedule: 'every day 04:00',
    timeZone: 'Asia/Taipei',
    region: REGION,
    secrets: [SMALL_TOOLS_CHAT_WEBHOOK_URL],
    timeoutSeconds: 540, // 支援大檔案，設為 9 分鐘
    memory: '256MiB'
  },
  async (event) => {
    const firestore = require('@google-cloud/firestore');
    const client = new firestore.v1.FirestoreAdminClient();
    const projectId = process.env.GCLOUD_PROJECT || admin.instanceId().app.options.projectId;
    const databaseName = client.databasePath(projectId, '(default)');

    // 專用備份桶（與 Firestore 同區域）。刻意不用 admin.storage() 的預設桶，
    // 本專案沒有啟用 Firebase Storage，拿到的會是不存在的桶名。
    const bucketName = process.env.BACKUP_BUCKET || `${projectId}-firestore-backups`;
    const day = taipeiDay();
    const prefix = `firestore_backups/${day}`;
    const outputUriPrefix = `gs://${bucketName}/${prefix}`;

    const webhook = (SMALL_TOOLS_CHAT_WEBHOOK_URL.value() || '').trim();
    const statusRef = admin.firestore()
      .collection(BACKUP_STATUS_PATH.col).doc(BACKUP_STATUS_PATH.doc);
    const startedAt = new Date().toISOString();

    const bucket = admin.storage().bucket(bucketName);

    try {
      // ⚠️ 冪等檢查：Firestore 匯出不允許寫進已存在的路徑，同一天重跑會噴
      //    INVALID_ARGUMENT: Path already exists。排程失敗會自動重試，若不先擋掉，
      //    一次失敗就會變成連續假警報轟炸。今天已備份完成就直接視為成功。
      const [existing] = await bucket.getFiles({ prefix });
      if (existing.some((f) => f.name.endsWith('overall_export_metadata'))) {
        const bytes0 = existing.reduce((n, f) => n + Number((f.metadata && f.metadata.size) || 0), 0);
        logger.info(`[Backup] ${day} 已有完整備份，略過重複匯出`);
        await statusRef.set({
          day, startedAt, finishedAt: new Date().toISOString(), status: 'ok',
          bytes: bytes0, fileCount: existing.length, outputUriPrefix,
          note: 'already-exists', expireAt: expiryTimestamp(),
        });
        return { success: true, skipped: true };
      }

      logger.info(`[Backup] 開始自動備份 Firestore，匯出至: ${outputUriPrefix}`);
      // 只匯出清單上的集合（不含使用紀錄）。讀不到最上層清單時，照固定清單備份，不讓備份停掉。
      let rootIds = [];
      try {
        rootIds = (await admin.firestore().listCollections()).map((c) => c.id);
      } catch (e) {
        logger.warn('[Backup] 讀不到最上層集合清單，改用固定清單', e);
      }
      const [operation] = await client.exportDocuments({
        name: databaseName,
        outputUriPrefix: outputUriPrefix,
        collectionIds: backupCollectionIds(rootIds),
      });
      logger.info(`[Backup] 匯出作業已啟動: ${operation.name}`);

      // ⚠️ exportDocuments 只是「啟動」長時間作業，回傳當下什麼都還沒寫出去。
      //    舊版到這裡就 return，所以匯出中途失敗永遠不會被發現。這裡等它真的跑完。
      const TIMEOUT_MS = 420000; // 留 2 分鐘給後續統計與警報，不要吃掉整個 540s
      let timer;
      try {
        await Promise.race([
          operation.promise(),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('__still_running__')), TIMEOUT_MS);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }

      // 統計實際產出。有 overall_export_metadata 才代表匯出完整跑完，
      // 只有一堆 output-* 檔可能是中途失敗的半成品。
      const [files] = await bucket.getFiles({ prefix });
      const bytes = files.reduce((n, f) => n + Number((f.metadata && f.metadata.size) || 0), 0);
      const complete = files.some((f) => f.name.endsWith('overall_export_metadata'));

      await statusRef.set({
        day, startedAt, finishedAt: new Date().toISOString(),
        status: complete ? 'ok' : 'incomplete',
        bytes, fileCount: files.length, outputUriPrefix,
        expireAt: expiryTimestamp(),
      });

      if (!complete) {
        logger.error('[Backup] 匯出結束但缺少完成標記，可能是半成品', { files: files.length });
        await pushSystemAlert(webhook, '每日備份可能不完整', [
          `日期：${day}`,
          `產出 ${files.length} 個檔案，但缺少 overall_export_metadata 完成標記`,
          `位置：${outputUriPrefix}`,
        ]);
        return;
      }

      logger.info(`[Backup] 備份完成：${files.length} 個檔案 / ${(bytes / 1048576).toFixed(2)} MiB`);
      return { success: true, files: files.length, bytes };
    } catch (error) {
      const msg = String((error && error.message) || error);

      // 競態下仍可能撞到（前面檢查完、匯出啟動前剛好有另一次跑完），一樣不算失敗
      if (msg.includes('Path already exists')) {
        logger.info(`[Backup] ${day} 已存在備份，視為完成`);
        await statusRef.set({
          day, startedAt, finishedAt: new Date().toISOString(), status: 'ok',
          outputUriPrefix, note: 'already-exists', expireAt: expiryTimestamp(),
        }, { merge: true });
        return;
      }

      const stillRunning = error && error.message === '__still_running__';
      await statusRef.set({
        day, startedAt, finishedAt: new Date().toISOString(),
        status: stillRunning ? 'running' : 'failed',
        error: stillRunning ? '' : String((error && error.message) || error).slice(0, 300),
        outputUriPrefix, expireAt: expiryTimestamp(),
      }, { merge: true });

      if (stillRunning) {
        // 還在跑不算失敗，不吵人；當天戰報會顯示狀態，隔天仍未完成才會被看見。
        logger.warn('[Backup] 匯出仍在進行中，本次不再等待');
        return;
      }

      logger.error('[Backup] Firestore 自動備份失敗:', error);
      await pushSystemAlert(webhook, '每日備份失敗', [
        `日期：${day}`,
        `錯誤：${msg.slice(0, 200)}`,
        '請檢查備份桶權限與 Cloud Functions log。',
      ]);
      // 刻意不 throw：拋出會讓排程重試，而重試多半以同樣原因再失敗一次，
      // 變成同一個問題連發好幾則警報。狀態已寫進 Firestore、警報也發了，
      // 當晚的戰報還會再帶一行，訊號足夠。
    }
  }
);

// 舊快照清理狀態：每日清理寫入、每日戰報讀出。
const SNAPSHOT_PRUNE_STATUS_PATH = { col: '_systemStatus', doc: 'lastSnapshotPrune' };
// 單次刪除上限（分段數）：久未執行累積太多時分幾天消化，不在一次排程裡跑到逾時。
const MAX_PRUNE_PARTS_PER_RUN = 5000;

/**
 * 🧹 同步快照定期清理 (pruneSyncSnapshots)：每天 05:30（台北）刪掉「被新版取代超過兩週」的舊快照。
 *
 * 每次上傳都會多一份完整快照、舊的從不刪，資料庫與每日備份因此天天長大
 * （2026-09-22 備份 9.5 MB → 10-07 155 MB）。保留規則見 snapshot-prune.js：
 * 目前版本與上一版本永遠保留，版本資訊不完整的班級整班跳過。
 *
 * ⚠️ 安全閘：當天 04:00 的備份必須成功才清，否則整天不動。排在備份之後，
 *    所以今天刪掉的快照，今天清晨的備份裡一定有（備份桶保留 30 天）。
 */
exports.pruneSyncSnapshots = onSchedule(
  {
    schedule: 'every day 05:30',
    timeZone: 'Asia/Taipei',
    region: REGION,
    secrets: [SMALL_TOOLS_CHAT_WEBHOOK_URL],
    timeoutSeconds: 540,
    memory: '512MiB',
  },
  async () => {
    const db = admin.firestore();
    const day = taipeiDay();
    const startedAt = new Date().toISOString();
    const statusRef = db.collection(SNAPSHOT_PRUNE_STATUS_PATH.col).doc(SNAPSHOT_PRUNE_STATUS_PATH.doc);
    const webhook = (SMALL_TOOLS_CHAT_WEBHOOK_URL.value() || '').trim();

    try {
      const bs = await db.collection(BACKUP_STATUS_PATH.col).doc(BACKUP_STATUS_PATH.doc).get();
      const backup = bs.exists ? bs.data() : null;
      if (!backup || backup.day !== day || backup.status !== 'ok') {
        logger.warn(`[Prune] ${day} 今日備份未成功，略過清理`, { backupDay: backup && backup.day, backupStatus: backup && backup.status });
        await statusRef.set({
          day, startedAt, finishedAt: new Date().toISOString(), status: 'skipped',
          reason: 'backup-not-ok', expireAt: expiryTimestamp(),
        });
        return;
      }

      // 只取 index 欄位：要的是路徑與建立時間，不必把每份約 60KB 的內容讀回來。
      // 學期封存的 archives/{key}/parts 也會被查到，groupSnapshotParts 會把它們排除。
      const partsSnap = await db.collectionGroup('parts').select('index').get();
      const roots = groupSnapshotParts(partsSnap.docs.map((d) => ({ path: d.ref.path, createMs: d.createTime.toMillis() })));

      const nowMs = Date.now();
      const plans = [];
      const rootList = [...roots.keys()];
      for (let i = 0; i < rootList.length; i += 20) {
        await Promise.all(rootList.slice(i, i + 20).map(async (root) => {
          const head = await db.doc(`${root}/appSettings/syncRevision`).get();
          const snapshots = [...roots.get(root).values()];
          plans.push({ snapshots, plan: planClassPrune({ snapshots, head: head.exists ? head.data() : null, nowMs }) });
        }));
      }

      // 一份快照的分段要嘛全部排入、要嘛整份留到明天，不會只刪一半
      const skipped = {};
      const removePaths = [];
      let removedSnapshots = 0, keptSnapshots = 0, deferredSnapshots = 0;
      for (const { snapshots, plan } of plans) {
        if (plan.action === 'skip') {
          skipped[plan.reason] = (skipped[plan.reason] || 0) + 1;
          keptSnapshots += snapshots.length;
          continue;
        }
        keptSnapshots += plan.keep.length;
        const byToken = new Map(snapshots.map((s) => [s.token, s]));
        for (const token of plan.remove) {
          const { paths } = byToken.get(token);
          if (removePaths.length + paths.length > MAX_PRUNE_PARTS_PER_RUN) { deferredSnapshots++; continue; }
          removePaths.push(...paths);
          removedSnapshots++;
        }
      }

      let failedParts = 0;
      const writer = db.bulkWriter();
      const deletes = removePaths.map((path) => writer.delete(db.doc(path)).catch((e) => {
        failedParts++;
        logger.warn('[Prune] 分段刪除失敗', { path, error: String((e && e.message) || e) });
      }));
      await writer.close();
      await Promise.all(deletes);

      const result = {
        day, startedAt, finishedAt: new Date().toISOString(),
        status: failedParts ? 'partial' : 'ok',
        keepDays: KEEP_DAYS, classes: roots.size,
        removedSnapshots, removedParts: removePaths.length - failedParts,
        keptSnapshots, deferredSnapshots, failedParts, skipped,
        expireAt: expiryTimestamp(),
      };
      await statusRef.set(result);
      logger.info(`[Prune] ${day} 清理 ${removedSnapshots} 份舊快照（${result.removedParts} 個分段），保留 ${keptSnapshots} 份`, { deferredSnapshots, failedParts, skipped });
    } catch (error) {
      const msg = String((error && error.message) || error);
      logger.error('[Prune] 舊快照清理失敗', error);
      await statusRef.set({
        day, startedAt, finishedAt: new Date().toISOString(), status: 'failed',
        error: msg.slice(0, 300), expireAt: expiryTimestamp(),
      }).catch(() => {});
      await pushSystemAlert(webhook, '舊快照清理失敗', [
        `日期：${day}`,
        `錯誤：${msg.slice(0, 200)}`,
        '各班目前版本不在清理範圍內；請檢查 Cloud Functions log。',
      ]);
      // 同每日備份：不 throw，避免排程重試連發警報。
    }
  }
);

/**
 * 維運小後台 API (R-D1)：列出所有教師的統計數據（班級數、最後同步時間、孤兒資料）。
 *
 * 🔐 安全防護：僅允許 ADMIN_EMAILS 中所列出的管理員 Email 調用，其餘一律攔截。
 */
// 🔐 維運後台僅限此名單帳號（與前端 js/google-auth-ui.js 的 ADMIN_EMAILS 對齊）
const ADMIN_EMAILS = ['ipad@mail2.smes.tyc.edu.tw'];

/** 核驗呼叫者為已登入的管理員，否則丟出 HttpsError；通過則回傳其 email。 */
function requireAdmin(request) {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', '必須先進行 Google 登入才能調用此介面');
  }
  const token = request.auth.token || {};
  const userEmail = String(token.email || '').toLowerCase().trim();
  // 只比對信箱文字不夠：哪天專案開了其他登入方式，別人可以弄出一個「信箱一樣、但沒驗證過」的帳號。
  // 所以還要確認這個信箱是 Google 驗證過的，而且真的是用 Google 登入。
  const provider = (token.firebase && token.firebase.sign_in_provider) || '';
  if (!ADMIN_EMAILS.includes(userEmail) || token.email_verified !== true || provider !== 'google.com') {
    logger.warn(`未經授權的後台存取嘗試: ${userEmail}`, { provider, emailVerified: token.email_verified === true });
    throw new HttpsError('permission-denied', '您沒有存取系統維運後台的權限');
  }
  return userEmail;
}

exports.getAdminStats = onCall(
  { region: REGION, cors: true, maxInstances: 5 },
  async (request) => {
    // 1. 身分與權限核驗（和其他維運函式共用同一套檢查）
    const userEmail = requireAdmin(request);

    try {
      logger.info(`管理員 ${userEmail} 正在存取系統維運後台數據`);

      // 2. 獲取所有 Firebase 註冊帳號
      const userMap = new Map();
      let nextPageToken;
      do {
        const listUsersResult = await admin.auth().listUsers(1000, nextPageToken);
        listUsersResult.users.forEach((userRecord) => {
          userMap.set(userRecord.uid, {
            email: userRecord.email || '',
            name: userRecord.displayName || '未具名老師',
            // 最後登入時間。⚠️ 這與 syncInfo.lastUploadAt（最後同步）是兩件事：
            //    同步要老師主動按，很多人只在本機用、從不上傳。實測 89 位有 email
            //    的老師中，17 位「從未同步但近 30 天有登入」——只看同步時間會把
            //    這些人誤判成沒在用。兩個欄位要並列，才看得出真實活躍度。
            lastSignIn: (userRecord.metadata && userRecord.metadata.lastSignInTime)
              ? new Date(userRecord.metadata.lastSignInTime).toISOString() : null,
          });
        });
        nextPageToken = listUsersResult.pageToken;
      } while (nextPageToken);

      // 3. 獲取所有在 Firestore 中有紀錄的 user document refs
      const usersCol = admin.firestore().collection('users');
      const userRefs = await usersCol.listDocuments();

      // 4. 並行查詢每位教師的資料
      const statsPromises = userRefs.map(async (userRef) => {
        const uid = userRef.id;
        const authUser = userMap.get(uid) || { email: '', name: '匿名/訪客帳號', lastSignIn: null };

        // 讀取 classProfiles, syncInfo 以及 classes
        const metaCol = userRef.collection('_meta');
        
        const [profilesDoc, syncInfoDoc, classesDocs, rootCols] = await Promise.all([
          metaCol.doc('classProfiles').get(),
          metaCol.doc('syncInfo').get(),
          userRef.collection('classes').listDocuments(),
          userRef.listCollections()   // 預設班級的資料直接掛在 users/{uid} 底下
        ]);

        const classProfiles = profilesDoc.exists ? (profilesDoc.data().profiles || []) : [];
        const syncInfo = syncInfoDoc.exists ? syncInfoDoc.data() : null;
        
        // 取得 classes 子集合中所有的班級 ID
        const cloudClassIds = classesDocs.map(doc => doc.id);
        
        // 對照班級名冊與雲端 classes 集合，篩選出孤兒班級
        //
        // ⚠️ 更正一個長期寫錯的註解：`default` **是會列在 classProfiles 裡的**。
        //    前端 class-profiles.js 的 loadProfiles() 會在名冊缺 default 時自動補上，
        //    實測 134 位有名冊的老師裡 133 位（99%）名冊中都有它。
        //    先前註解寫成「不列在 classProfiles 中」，正是 v3.16.2 那個
        //    「一鍵同步把預設班列兩次」bug 的思路來源——有人照這句話去硬塞一筆
        //    default，結果同一個班出現兩次、資料被上傳兩遍。
        //    這裡改用 Set 併入，名冊有沒有 default 兩種情況都正確。
        const activeClassIds = new Set(classProfiles.map(p => String(p.id)));
        activeClassIds.add('default');

        const orphans = cloudClassIds.filter(id => !activeClassIds.has(id));

        // 「未備份班級」＝名冊上有，但雲端根本沒資料的班。這種班只存在老師那台電腦裡，
        // 電腦壞掉或清掉瀏覽器資料就沒了，而且後台其他欄位都看不出來
        // （最後同步時間只要同步過一個班就會有值）。實測 30 位使用者、106 個班屬於這類。
        //
        // 兩種情況都要算，缺一種就會漏掉（實測 86 + 20）：
        //   a. classes 集合裡連這個班的文件都沒有 → 從沒同步過
        //   b. 文件在（切換班級時寫的班級標記），但底下沒有任何資料子集合 → 只有標記沒有資料
        const cloudClassIdSet = new Set(cloudClassIds);
        const registryIds = Array.from(activeClassIds);
        const markerOnly = await Promise.all(
          registryIds
            .filter(id => id !== 'default' && cloudClassIdSet.has(id))
            .map(async (id) => {
              const subs = await userRef.collection('classes').doc(id).listCollections();
              return subs.length === 0 ? id : null;
            })
        );
        const unbacked = registryIds
          .filter(id => id !== 'default' && !cloudClassIdSet.has(id))
          .concat(markerOnly.filter(Boolean));
        // 預設班級：資料掛在 users/{uid} 底下，沒有 students 就是沒備份過
        const rootColIds = new Set(rootCols.map(c => c.id));
        if (activeClassIds.has('default') && !rootColIds.has('students')) {
          const snapshotHead = await userRef.collection('appSettings').doc('syncRevision').get();
          if (!snapshotHead.exists) unbacked.push('default');
        }

        return {
          uid,
          email: authUser.email,
          name: authUser.name,
          lastSignIn: authUser.lastSignIn || null,
          // 用去重後的集合計數：名冊本來就含 default 時不會多算，
          // 極少數舊帳號名冊缺 default 時也不會少算那個班。
          classCount: activeClassIds.size,
          orphanCount: orphans.length,
          orphans: orphans,
          // 名冊上有、雲端卻沒有資料的班（等於完全沒有雲端備份）
          unbackedCount: unbacked.length,
          unbacked: unbacked,
          lastSync: syncInfo && syncInfo.lastUploadAt ? syncInfo.lastUploadAt.toDate().toISOString() : null,
          device: syncInfo ? (syncInfo.device || '') : ''
        };
      });

      const results = await Promise.all(statsPromises);
      
      // 根據最後同步時間排序（最近同步的排在前面）
      results.sort((a, b) => {
        if (!a.lastSync) return 1;
        if (!b.lastSync) return -1;
        return new Date(b.lastSync) - new Date(a.lastSync);
      });

      return { ok: true, data: results };
    } catch (error) {
      logger.error('讀取維運統計資料失敗:', error);
      throw new HttpsError('internal', '讀取統計資料時發生系統內部錯誤');
    }
  }
);

// 一個班級底下會有的資料子集合。明細統計與清理備份都走這份清單，
// 兩邊共用才不會出現「明細說有 3 筆、備份卻少一種」的落差。
// 名稱要和前端實際寫入的一致（js/firebase-sync.js 的 COLLECTIONS）：聯絡簿是 notebooks、公告是 classAnnouncements。
// 清理前的備份不再用這份名單，而是 purge-backup.js 依實際存在的子集合整棵讀下來。
const RECORD_COLLECTIONS = [
  'students', 'pointsHistory', 'groups', 'notebooks', 'homeworks',
  'homeworkChecks', 'lotteryHistory', 'classAnnouncements', 'examData',
  'appSettings', 'archives',
];

/** 找出某老師的孤兒班級 ref（雲端有 classes/{id} 卻不在 _meta/classProfiles 名冊裡）。 */
async function findOrphanRefs(userRef) {
  const [profilesDoc, classDocRefs] = await Promise.all([
    userRef.collection('_meta').doc('classProfiles').get(),
    userRef.collection('classes').listDocuments(),
  ]);
  const existingProfiles = (profilesDoc.exists && Array.isArray(profilesDoc.data().profiles))
    ? profilesDoc.data().profiles.slice()
    : [];
  const knownIds = new Set(existingProfiles.map(p => String(p.id)));
  knownIds.add('default'); // default 班合法、不算孤兒
  return {
    existingProfiles,
    orphanRefs: classDocRefs.filter(ref => !knownIds.has(ref.id)),
  };
}

/**
 * 維運後台「孤兒明細」(R-D3a)：列出某老師每個孤兒班的學生數、建立日、範例姓名，
 * 供管理員「先檢視再勾選」哪些要救——避免把老師刻意刪掉的殘留無腦復原。
 *
 * 🔐 僅限 ADMIN_EMAILS（唯讀，不寫入）。
 */
exports.getTeacherOrphanDetails = onCall(
  { region: REGION, cors: true, maxInstances: 5 },
  async (request) => {
    requireAdmin(request);
    const targetUid = String((request.data && request.data.uid) || '').trim();
    if (!targetUid) throw new HttpsError('invalid-argument', '缺少必要參數 uid');

    try {
      const userRef = admin.firestore().collection('users').doc(targetUid);
      const { orphanRefs } = await findOrphanRefs(userRef);

      const details = await Promise.all(orphanRefs.map(async (ref) => {
        // marker 名稱（若有）
        let markerName = '';
        try {
          const snap = await ref.get();
          if (snap.exists) {
            const d = snap.data() || {};
            if (d.name && String(d.name) !== ref.id) markerName = String(d.name);
          }
        } catch (e) { /* 純幽靈，無 marker */ }

        // 學生數與範例姓名（rosters 都很小，直接讀）
        let studentCount = 0;
        let sampleNames = [];
        try {
          const stu = await ref.collection('students').get();
          studentCount = stu.size;
          sampleNames = stu.docs.slice(0, 5)
            .map(d => (d.data() && d.data().name) || '')
            .filter(Boolean);
        } catch (e) { /* 無 students 子集合 */ }

        // 教學紀錄量與最後異動時間 —— 判斷「這份殘留還有沒有價值、是不是真的舊」
        // 的關鍵。只看建立日期會誤判（重複建立的班日期也很合理），
        // 最後異動時間才看得出老師是用到學期末還是建完就沒碰。
        const counts = {};
        let lastWriteMs = 0;
        await Promise.all(RECORD_COLLECTIONS.map(async (name) => {
          try {
            const snap = await ref.collection(name).get();
            counts[name] = snap.size;
            snap.docs.forEach((d) => {
              const t = d.updateTime ? d.updateTime.toMillis() : 0;
              if (t > lastWriteMs) lastWriteMs = t;
            });
          } catch (e) { counts[name] = 0; }
        }));

        const head = await ref.collection('appSettings').doc('syncRevision').get();
        if (head.exists && head.data().schema === 1) {
          studentCount = Number(head.data().students) || 0;
          counts.pointsHistory = Number(head.data().pointsHistory) || 0;
          sampleNames = []; // Legacy roster names may no longer match the active snapshot.
          lastWriteMs = Date.parse(head.data().at) || lastWriteMs;
        }
        return {
          id: ref.id,
          markerName,
          suggestedName: markerName || placeholderClassName(ref.id),
          createdLabel: classCreatedLabel(ref.id),
          studentCount,
          sampleNames,
          counts,
          totalRecords: Object.keys(counts).reduce((n, k) => n + (counts[k] || 0), 0),
          lastWrite: lastWriteMs ? new Date(lastWriteMs).toISOString() : null,
        };
      }));

      // 有學生的排前面，方便判斷
      details.sort((a, b) => b.studentCount - a.studentCount);
      return { ok: true, data: details };
    } catch (error) {
      if (error instanceof HttpsError) throw error;
      logger.error('讀取孤兒明細失敗:', error);
      throw new HttpsError('internal', '讀取孤兒明細時發生系統內部錯誤');
    }
  }
);

/**
 * 維運後台「指定救援」(R-D3)：管理員代老師把「勾選的」孤兒班補回名冊。
 *
 * ⚠️ 一定要傳 classIds（要救哪幾個），不再無腦救全部——孤兒可能是老師刻意刪掉的殘留。
 * 🔐 僅限 ADMIN_EMAILS。✅ 只「增補」名冊（聯集），絕不刪除老師既有任何班級。
 *    只會處理「真的是孤兒」的 id（防止傳入亂寫的 id 污染名冊）。
 */
exports.repairTeacherRegistry = onCall(
  { region: REGION, cors: true, maxInstances: 5 },
  async (request) => {
    const adminEmail = requireAdmin(request);

    const targetUid = String((request.data && request.data.uid) || '').trim();
    if (!targetUid) throw new HttpsError('invalid-argument', '缺少必要參數 uid');

    const wantIds = Array.isArray(request.data && request.data.classIds)
      ? request.data.classIds.map(String)
      : [];
    if (wantIds.length === 0) {
      throw new HttpsError('invalid-argument', '請至少勾選一個要救援的班級（classIds）');
    }

    try {
      const db = admin.firestore();
      const userRef = db.collection('users').doc(targetUid);
      const { existingProfiles, orphanRefs } = await findOrphanRefs(userRef);

      // 只救「真的是孤兒」且「有勾選」的 id
      const wantSet = new Set(wantIds);
      const targetRefs = orphanRefs.filter(ref => wantSet.has(ref.id));
      if (targetRefs.length === 0) {
        return { ok: true, recovered: 0, names: [], afterCount: existingProfiles.length };
      }

      const recoveredProfiles = await Promise.all(targetRefs.map(async (ref) => {
        let markerName = '';
        let icon = null;
        let color = null;
        try {
          const snap = await ref.get();
          if (snap.exists) {
            const d = snap.data() || {};
            if (d.name && String(d.name) !== ref.id) markerName = String(d.name);
            icon = d.icon || null;
            color = d.color || null;
          }
        } catch (e) { /* 純幽靈父文件 */ }
        return {
          id: ref.id,
          name: markerName || placeholderClassName(ref.id),
          icon,
          color,
          recoveredByAdmin: true,
          recoveredAt: new Date().toISOString(),
        };
      }));

      const mergedProfiles = existingProfiles.concat(recoveredProfiles);
      await userRef.collection('_meta').doc('classProfiles').set(
        { profiles: mergedProfiles, updatedAt: admin.firestore.FieldValue.serverTimestamp() },
        { merge: true }
      );

      // 為救回的班級補寫 marker，讓老師自己的裝置之後也 discover 得到
      const batch = db.batch();
      recoveredProfiles.forEach((p) => {
        batch.set(userRef.collection('classes').doc(p.id), {
          isClassMarker: true,
          name: p.name,
          icon: p.icon,
          color: p.color,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
      });
      await batch.commit();

      logger.info(`[Rescue] ${adminEmail} 已為 ${targetUid} 救回 ${recoveredProfiles.length} 個指定孤兒班級`);
      return {
        ok: true,
        recovered: recoveredProfiles.length,
        names: recoveredProfiles.map(p => p.name),
        afterCount: mergedProfiles.length,
      };
    } catch (error) {
      if (error instanceof HttpsError) throw error;
      logger.error('救援孤兒班級失敗:', error);
      throw new HttpsError('internal', '救援孤兒班級時發生系統內部錯誤');
    }
  }
);

/** 由 classId（多半是 String(Date.now())）推算建立日字串，無法判讀則回空字串。 */
function classCreatedLabel(classId) {
  const n = Number(classId);
  if (Number.isFinite(n) && n > 1000000000000) { // 約 2001 年後的毫秒時間戳
    try {
      return new Date(n).toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' });
    } catch (e) { /* fallthrough */ }
  }
  return '';
}

/** 由 classId 推算一個可讀暫名，救援後老師可自行改名。 */
function placeholderClassName(classId) {
  const label = classCreatedLabel(classId);
  return label ? `救回的班級（${label} 建立）` : `救回的班級（${classId}）`;
}

// ─────────────────────────────────────────────────────────────
// 🗺️ C：縣市維度 —— 由學校 email 網域推算縣市
//
// 台灣教育網域規則：`<校名>.<縣市碼>.edu.tw`，縣市碼是 `edu.tw` 前面那一段。
// 例：mail2.smes.tyc.edu.tw → tyc；ms.ypps.tp.edu.tw → tp；
//     mymail.df.kh.edu.tw → kh；apps.ntpc.edu.tw → ntpc。
//
// ⚠️ 下表分兩類，混用會出事，改的時候看清楚：
//   [已驗證] = 2026-09-03 從本專案真實帳號資料中實際觀察到的代碼。
//   [未驗證] = 依同一命名規則推測、但目前使用者裡還沒出現過的縣市。
// 任何對不上的網域都會落進 unmappedDomains 一覽（不會被默默吞掉），
// 看到有人落在那裡就把代碼補進來。
// ─────────────────────────────────────────────────────────────
const COUNTY_BY_CODE = {
  // ── [已驗證] 真實資料中出現過 ──
  tp: '臺北市', ntpc: '新北市', kl: '基隆市', tyc: '桃園市',
  hcc: '新竹縣', tc: '臺中市', chc: '彰化縣', kh: '高雄市',
  ilc: '宜蘭縣', hlc: '花蓮縣', ttct: '臺東縣', km: '金門縣',
  // ── [未驗證] 依命名規則推測，目前尚無使用者 ──
  hc: '新竹市', mlc: '苗栗縣', ntct: '南投縣', ylc: '雲林縣',
  cyc: '嘉義縣', cy: '嘉義市', tn: '臺南市', ptc: '屏東縣',
  phc: '澎湖縣', matsu: '連江縣',
};

// 大專院校等「自有 .edu.tw 網域」的學校：不走 <校名>.<縣市碼>.edu.tw 規則，
// 網域第三段是學校代碼而不是縣市碼。這裡直接對應到學校實際所在縣市，
// 讓這些老師也能正確計入縣市分佈。
//
// ⚠️ 千萬別把這些代碼塞進 COUNTY_BY_CODE —— 那是縣市碼表，混進學校碼會讓
//    後人（和我自己）誤以為 ctcn、nttu 是某個縣市的代碼。
const INSTITUTION_BY_CODE = {
  ctcn: { county: '新北市', name: '耕莘健康管理專科學校' },
  nttu: { county: '臺東縣', name: '國立臺東大學' },
};

// 是 .edu.tw 但本質上跨縣市、無從歸屬的帳號（教育部教育雲共用帳號）。
// 這類**不可以**進縣市分佈，否則圖上會出現一根不是縣市的假長條。
const CROSS_COUNTY_EDU = {
  go: '教育雲帳號（跨縣市）',
};

/**
 * 由 email 判斷歸屬。回傳：
 *   county      縣市名，判不出為 null（只有真正的縣市會有值）
 *   school      學校名，僅自有網域的大專院校才有
 *   crossCounty 跨縣市帳號的標籤（如教育雲），否則為空字串
 *   code        .edu.tw 網域的第三段（非教育網域為空字串）
 *   domain      完整網域
 */
function classifyEmail(email) {
  const e = String(email || '').toLowerCase().trim();
  const at = e.indexOf('@');
  const empty = { county: null, school: '', crossCounty: '', code: '', domain: '' };
  if (at < 0) return empty;
  const domain = e.slice(at + 1);
  const parts = domain.split('.');

  // 非教育網域（gmail / hotmail / 自架網域…）
  if (parts.length < 3 || parts[parts.length - 2] !== 'edu' || parts[parts.length - 1] !== 'tw') {
    return { county: null, school: '', crossCounty: '', code: '', domain };
  }

  const code = parts[parts.length - 3];
  if (COUNTY_BY_CODE[code]) {
    return { county: COUNTY_BY_CODE[code], school: '', crossCounty: '', code, domain };
  }
  if (INSTITUTION_BY_CODE[code]) {
    const inst = INSTITUTION_BY_CODE[code];
    return { county: inst.county, school: inst.name, crossCounty: '', code, domain };
  }
  if (CROSS_COUNTY_EDU[code]) {
    return { county: null, school: '', crossCounty: CROSS_COUNTY_EDU[code], code, domain };
  }
  // 是 .edu.tw 卻對不上任何表 → 讓它浮出來，不要默默歸成「其他」
  return { county: null, school: '', crossCounty: '', code, domain };
}

/** 兩個日期相差幾天（以台北日界線計）。 */
function daysSince(iso) {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return null;
  return Math.floor((Date.now() - t) / 86400000);
}

/**
 * 📊 D：維運後台「使用活動」資料來源。
 *
 * 資料有兩個來源，各補各的缺口：
 *   ① Firebase Auth 的 creationTime / lastSignInTime —— 這是**歷史資料**。
 *      v3.13.0 之前沒有任何事件留底，但 Auth 一直都記著每個帳號何時註冊、
 *      最後何時登入，足以重建老師成長曲線、活躍度與縣市分佈。
 *   ② Firestore `_usageEvents` —— 2026-09-03 起才有，提供每日活躍趨勢與
 *      功能熱度這類 Auth 給不了的細節。
 *
 * 🔐 僅限 ADMIN_EMAILS（唯讀，不寫入）。
 */
exports.getUsageAnalytics = onCall(
  { region: REGION, cors: true, maxInstances: 5, timeoutSeconds: 120, memory: '512MiB' },
  async (request) => {
    const adminEmail = requireAdmin(request);
    logger.info(`管理員 ${adminEmail} 正在讀取使用活動分析`);

    try {
      // ── ① Auth：走訪所有帳號 ──
      let total = 0;
      let anonymous = 0;
      const teachers = [];
      let pageToken;
      do {
        const res = await admin.auth().listUsers(1000, pageToken);
        res.users.forEach((u) => {
          total++;
          const email = (u.email || '').toLowerCase().trim();
          if (!email) { anonymous++; return; }
          teachers.push({
            email,
            name: u.displayName || '',
            created: (u.metadata && u.metadata.creationTime) || null,
            lastSignIn: (u.metadata && u.metadata.lastSignInTime) || null,
          });
        });
        pageToken = res.pageToken;
      } while (pageToken);

      // 成長曲線（依註冊月份）
      const byMonth = {};
      // 活躍度（依最後登入距今天數）
      const activity = { today: 0, last7: 0, last30: 0, last90: 0, older: 0, never: 0 };
      // 縣市與學校
      const countyMap = {};
      const schoolMap = {};
      const unmapped = {};
      const personalMap = {};   // 個人信箱網域（gmail.com 等）另外統計
      const crossCounty = {};   // 教育雲等跨縣市帳號，不歸任何縣市
      const schoolNames = {};   // 網域 → 學校全名（僅大專院校自有網域有）
      let personalEmail = 0;

      teachers.forEach((t) => {
        const m = t.created ? new Date(t.created).toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' }).slice(0, 7) : '';
        if (m) byMonth[m] = (byMonth[m] || 0) + 1;

        const d = daysSince(t.lastSignIn);
        if (d === null) activity.never++;
        else if (d < 1) activity.today++;
        else if (d < 7) activity.last7++;
        else if (d < 30) activity.last30++;
        else if (d < 90) activity.last90++;
        else activity.older++;

        const c = classifyEmail(t.email);
        // 學校排行只能收教育網域：gmail.com 不是學校，
        // 混進去會以 34 位霸佔第一名，把真正的學校擠下去。
        if (c.domain) {
          if (c.county || c.code) schoolMap[c.domain] = (schoolMap[c.domain] || 0) + 1;
          else personalMap[c.domain] = (personalMap[c.domain] || 0) + 1;
        }
        if (c.school) schoolNames[c.domain] = c.school;
        if (c.county) {
          if (!countyMap[c.county]) countyMap[c.county] = { name: c.county, teachers: 0, schools: {} };
          countyMap[c.county].teachers++;
          countyMap[c.county].schools[c.domain] = true;
        } else if (c.crossCounty) {
          crossCounty[c.crossCounty] = (crossCounty[c.crossCounty] || 0) + 1;  // 教育雲等跨縣市帳號
        } else if (c.code) {
          unmapped[c.domain] = (unmapped[c.domain] || 0) + 1;   // 是 .edu.tw 但代碼不認得
        } else {
          personalEmail++;                                       // gmail 等個人信箱
        }
      });

      const growth = Object.keys(byMonth).sort().reduce((acc, m) => {
        const prev = acc.length ? acc[acc.length - 1].cumulative : 0;
        acc.push({ month: m, count: byMonth[m], cumulative: prev + byMonth[m] });
        return acc;
      }, []);

      const counties = Object.keys(countyMap)
        .map((k) => ({
          name: countyMap[k].name,
          teachers: countyMap[k].teachers,
          schools: Object.keys(countyMap[k].schools).length,
        }))
        .sort((a, b) => b.teachers - a.teachers);

      const schools = Object.keys(schoolMap)
        .map((d) => ({
          domain: d,
          teachers: schoolMap[d],
          county: classifyEmail('x@' + d).county || '',
          name: schoolNames[d] || '',
        }))
        .sort((a, b) => b.teachers - a.teachers)
        .slice(0, 20);

      // ── ② _usageEvents：近 30 天趨勢與功能熱度 ──
      const since = new Date(Date.now() - 30 * 86400000)
        .toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' });
      // 依日期排序分頁讀完（以前一次 limit 20000 又沒排序，超過時丟掉的常是最新幾天；v3.74.4）
      const eventsRead = await readAllPages(admin.firestore()
        .collection(EVENT_LOG_COLLECTION)
        .where('day', '>=', since)
        .orderBy('day'), 1000, 60000);
      const snap = eventsRead.docs;

      const dayMap = {};
      const featureTotals = {};
      // 錯誤紀錄：依訊息分組。
      // ⚠️ 這裡看得到的會比 Google Chat 通知**多**——錯誤推播有「每人每日 5 則」上限，
      //    超過的仍會留底但不推播（notifyUsage 是先 log 再判斷 push 配額）。
      //    所以出大狀況時，手機只會響 5 次，完整清單要來這裡看。
      const errorMap = {};
      snap.forEach((doc) => {
        const d = doc.data() || {};
        const day = d.day || '';
        if (!day) return;
        if (!dayMap[day]) dayMap[day] = { day, events: 0, uids: {} };
        dayMap[day].events++;
        if (d.uid) dayMap[day].uids[d.uid] = true;
        if (d.type === 'feature_summary') {
          Object.entries(canonicalizeFeatureStats(d.stats)).forEach(([label, count]) => {
            featureTotals[label] = (featureTotals[label] || 0) + count;
          });
        }
        if (d.type === 'error' && !isSyncConflictEvent(d) && !isExpectedSyncWait(d) && !isRecoverableOfflineSync(d)) {
          const msg = clip(redactLegacyStudentNames(d.message), 200) || '(無訊息)';
          if (!errorMap[msg]) {
            errorMap[msg] = { message: msg, count: 0, uids: {}, contexts: {}, devices: {}, urls: {}, apps: {}, lastTs: '', firstDay: day };
          }
          const g = errorMap[msg];
          g.count++;
          g.apps[appLabel(resolveSourceApp(d))] = true;
          if (d.uid) g.uids[d.uid] = d.name || d.email || d.uid;
          // 舊紀錄可能還留著舊版寫入的學生姓名：只遮蔽顯示，不改、不刪原紀錄。
          if (d.context) g.contexts[clip(redactLegacyStudentNames(d.context), 80)] = true;
          if (d.ua) g.devices[deviceLabel(d.ua)] = true;
          if (d.url) g.urls[clip(d.url, 120)] = true;
          const ts = d.ts || '';
          if (ts > g.lastTs) g.lastTs = ts;
          if (day < g.firstDay) g.firstDay = day;
        }
      });

      const errors = Object.keys(errorMap).map((k) => {
        const g = errorMap[k];
        return {
          message: g.message,
          count: g.count,
          teachers: Object.values(g.uids).slice(0, 5),
          teacherCount: Object.keys(g.uids).length,
          contexts: Object.keys(g.contexts).slice(0, 3),
          devices: Object.keys(g.devices).slice(0, 3),
          urls: Object.keys(g.urls).slice(0, 2),
          apps: Object.keys(g.apps),
          lastTs: g.lastTs,
          firstDay: g.firstDay,
        };
      }).sort((a, b) => b.count - a.count);

      const days = Object.keys(dayMap).sort().map((k) => ({
        day: k,
        events: dayMap[k].events,
        activeTeachers: Object.keys(dayMap[k].uids).length,
      }));

      const features = Object.keys(featureTotals)
        .map((k) => ({ label: k, count: featureTotals[k] }))
        .sort((a, b) => b.count - a.count);

      return {
        ok: true,
        data: {
          generatedAt: new Date().toISOString(),
          eventsSince: since,
          accounts: { total, teachers: teachers.length, anonymous, personalEmail },
          growth,
          activity,
          counties,
          schools,
          unmappedDomains: Object.keys(unmapped)
            .map((d) => ({ domain: d, teachers: unmapped[d] }))
            .sort((a, b) => b.teachers - a.teachers),
          crossCountyAccounts: Object.keys(crossCounty)
            .map((k) => ({ label: k, teachers: crossCounty[k] }))
            .sort((a, b) => b.teachers - a.teachers),
          personalDomains: Object.keys(personalMap)
            .map((d) => ({ domain: d, teachers: personalMap[d] }))
            .sort((a, b) => b.teachers - a.teachers),
          events: { days, features, totalEvents: snap.length, errors, truncated: eventsRead.truncated },
        },
      };
    } catch (error) {
      if (error instanceof HttpsError) throw error;
      logger.error('讀取使用活動分析失敗:', error);
      throw new HttpsError('internal', '讀取使用活動分析時發生系統內部錯誤');
    }
  }
);

/**
 * 從「使用者勾選的 id」篩出真正可以刪的目標。整個清理功能的安全核心，
 * 抽成純函式是為了能單獨測——這行寫錯就是刪掉老師正在用的班。
 *
 * 規則：只有「現在確實是殘留」的 id 能過；`default` 永不可刪；
 * 重複的 id 只算一次；其餘一律拒絕並回報，讓呼叫端看得到被擋掉什麼。
 */
function selectPurgeTargets(wantIds, orphanIdList) {
  const orphanIds = new Set(orphanIdList.map(String));
  const seen = new Set();
  const targets = [];
  const rejected = [];
  wantIds.map(String).forEach((id) => {
    if (seen.has(id)) return;
    seen.add(id);
    if (id !== 'default' && orphanIds.has(id)) targets.push(id);
    else rejected.push(id);
  });
  return { targets, rejected };
}

/**
 * 🧹 清理「已刪除班級」的殘留資料 (v3.16.0)。
 *
 * 背景：`deleteClassFromCloud`（前端）刪班時只移除名冊與 marker，子集合資料
 * 留在雲端——瀏覽器端無法遞迴刪除子集合。所以每刪一個班就固定留下一份殘留，
 * 只增不減。這支用 Admin SDK 的 recursiveDelete 真正清掉。
 *
 * 🔴 這是**不可逆刪除**，而且動的是別人的資料。三道安全機制：
 *   1. 一定要傳 classIds，沒有「清除全部」的入口。
 *   2. 每個 id 都會重新驗證「它現在真的是殘留」（不在 _meta/classProfiles 裡）。
 *      傳進來的 id 只要出現在名冊中，或是 default，一律拒絕——避免打錯字或
 *      前端傳錯就刪掉老師正在用的班。
 *   3. 刪除前先把整個班的資料匯出成 JSON 存到備份桶，救得回來。
 *      備份失敗就中止該班的刪除（寧可不刪，也不要刪了沒得救）。
 *
 * 🔐 僅限 ADMIN_EMAILS。
 */
exports.purgeDeletedClassLeftovers = onCall(
  { region: REGION, cors: true, maxInstances: 3, timeoutSeconds: 300, memory: '512MiB' },
  async (request) => {
    const adminEmail = requireAdmin(request);

    const targetUid = String((request.data && request.data.uid) || '').trim();
    if (!targetUid) throw new HttpsError('invalid-argument', '缺少必要參數 uid');

    const wantIds = Array.isArray(request.data && request.data.classIds)
      ? request.data.classIds.map(String).filter(Boolean)
      : [];
    if (wantIds.length === 0) {
      throw new HttpsError('invalid-argument', '請至少勾選一個要清理的班級（classIds）');
    }

    const db = admin.firestore();
    const userRef = db.collection('users').doc(targetUid);

    // ── 安全機制 2：只允許「現在確實是殘留」的 id ──
    const { orphanRefs } = await findOrphanRefs(userRef);
    const { targets, rejected } = selectPurgeTargets(wantIds, orphanRefs.map((r) => r.id));
    if (rejected.length) {
      logger.warn('[Purge] 拒絕清理非殘留 id', { uid: targetUid, rejected });
    }
    if (targets.length === 0) {
      throw new HttpsError('failed-precondition',
        '勾選的班級都不是殘留資料（可能已被清理，或它其實還在老師的班級名冊中），為安全起見未執行任何刪除');
    }

    const bucketName = process.env.BACKUP_BUCKET
      || `${process.env.GCLOUD_PROJECT || 'class-4719f'}-firestore-backups`;
    const bucket = admin.storage().bucket(bucketName);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');

    const results = [];
    // 函式最長 300 秒：留 60 秒給最後一個班的刪除與回應。時間不夠就不開始下一個班，
    // 回報 deferred 讓管理員再按一次，不要在備份或刪除做到一半時被系統中止。
    const startedAt = Date.now();
    const BUDGET_MS = 240000;
    for (const classId of targets) {
      if (Date.now() - startedAt > BUDGET_MS) { results.push({ classId, status: 'deferred', error: '這次時間不夠，未處理' }); continue; }
      const classRef = userRef.collection('classes').doc(classId);

      // Snapshot parts are nested. Never recursively purge with the legacy flat backup.
      const snapshots = await classRef.collection('syncSnapshots').listDocuments();
      if (snapshots.length) { results.push({ classId, status: 'fail', error: '此班含完整版本備份，已保護並停止舊版清理流程' }); continue; }

      // ── 安全機制 3：先備份（整棵子集合樹，任意深度），讀回核對無誤才刪 ──
      // recursiveDelete 會刪掉所有層；備份也必須涵蓋所有層，否則沒備到的永遠救不回來。
      let docCount = 0;
      let backupPath = '';
      try {
        const marker = await classRef.get();
        const docs = await dumpTree(classRef);
        docCount = docs.length;
        const dump = buildDump({
          uid: targetUid, classId, classPath: classRef.path,
          marker: marker.exists ? marker.data() : null,
          docs, purgedBy: adminEmail, at: new Date().toISOString(),
        });
        const path = `deleted_leftovers/${targetUid}/${classId}-${stamp}.json`;
        const file = bucket.file(path);
        await file.save(JSON.stringify(dump), { contentType: 'application/json; charset=utf-8' });
        const [saved] = await file.download();
        verifyDump(saved.toString('utf8'), docs);
        backupPath = `gs://${bucketName}/${path}`;
        logger.info(`[Purge] 已備份並核對 ${classId}（${docCount} 筆，含所有子集合）→ ${backupPath}`, { counts: dump.counts });
      } catch (err) {
        // 備份失敗就不刪。寧可留著殘留，也不要刪了救不回來。
        logger.error(`[Purge] 備份 ${classId} 失敗，跳過刪除`, err);
        results.push({ classId, status: 'backup-failed', error: String(err && err.message || err) });
        continue;
      }

      // ── 真正刪除（含所有子集合）──
      try {
        await db.recursiveDelete(classRef);
        logger.info(`[Purge] ${adminEmail} 已清理 ${targetUid}/${classId}（${docCount} 筆文件）`);
        results.push({ classId, status: 'purged', docCount, backupPath });
      } catch (err) {
        logger.error(`[Purge] 刪除 ${classId} 失敗`, err);
        results.push({ classId, status: 'delete-failed', error: String(err && err.message || err) });
      }
    }

    const purged = results.filter((r) => r.status === 'purged');
    return {
      ok: true,
      purged: purged.length,
      docCount: purged.reduce((n, r) => n + (r.docCount || 0), 0),
      rejected,
      results,
    };
  }
);
