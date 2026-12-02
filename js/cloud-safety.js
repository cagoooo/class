/** Immutable class snapshots, published with a Firestore compare-and-swap transaction.
 * Legacy collections remain untouched. Only a complete, verified snapshot becomes current.
 */
(function () {
    'use strict';
    const core = ['students', 'groups', 'pointsHistory'];
    const current = () => localStorage.getItem('currentClassId') || 'default';
    const raw = k => window.ClassAwareStorage?.rawGet ? window.ClassAwareStorage.rawGet(k) : localStorage.getItem(k);
    const rawSet = (k, v) => window.ClassAwareStorage?.rawSet ? window.ClassAwareStorage.rawSet(k, v) : localStorage.setItem(k, v);
    const rawRemove = k => window.ClassAwareStorage?.rawRemove ? window.ClassAwareStorage.rawRemove(k) : localStorage.removeItem(k);
    const globalKeys = ['clockSettings', 'noRepeatLottery', 'examLightMode', 'examAnalogClock', 'examSoundsEnabled', 'homeworkDashboardView', 'theme'];
    const keyFor = (k, id) => id === 'default' || globalKeys.includes(k) ? k : `${k}-${id}`;
    const keys = () => [...new Set([...core, ...(window.ClassAwareStorage?.SHARED_KEYS || []), ...globalKeys])];
    const context = id => {
        const uid = window.FirebaseConfig?.getCurrentUserId();
        const db = window.FirebaseConfig?.getDb();
        if (!uid || !db || !window.FirebaseConfig.isConnected()) throw Object.assign(Error('請先登入 Google 帳號'), { code: 'sync-auth-required' });
        // 這台的班級資料不屬於目前帳號（同一台電腦換老師、正在切換）：不讀也不寫，等 AccountVault 換好
        if (window.AccountVault && window.FirebaseConfig.isGoogleUser?.() && !window.AccountVault.owns(uid)) throw Object.assign(Error('這台電腦的班級資料正在切換帳號'), { code: 'sync-auth-required' });
        return { uid, db, id: id || current() };
    };
    // 寫入雲端只限 Google 帳號：開頁自動建立的匿名身分只綁在這個瀏覽器，
    // 寫上去只會留下沒人認領的學生資料，所以匿名時資料只留在本機。
    const writeContext = id => {
        if (!window.FirebaseConfig?.canWriteCloud?.()) throw Object.assign(Error('登入 Google 才會雲端備份與跨裝置同步；目前資料只存在這台裝置'), { code: 'sync-auth-required' });
        const c = context(id);
        return c;
    };
    // 中途登出或換帳號是「等老師重新登入」，不是寵物或同步故障（code 讓 report() 走等待分支）
    const sameAccount = c => { if (window.FirebaseConfig.getCurrentUserId() !== c.uid) throw Object.assign(Error('登入帳號已改變，已停止同步'), { code: 'sync-auth-required' }); };
    const root = c => c.id === 'default' ? c.db.collection('users').doc(c.uid) : c.db.collection('users').doc(c.uid).collection('classes').doc(c.id);
    const doc = (c, path) => { const [collection, id] = path.split('/'); return root(c).collection(collection).doc(id); };
    const baseKey = c => `cloudSafetyBase:${c.uid}:${c.id}`;
    const dirtyKey = (uid, id) => `cloudSafetyDirty:${uid}:${id}`;
    const recoveryKey = c => `${c.uid || 'local'}:${c.id}`;
    // 後來才加入同步的設定：沒設定過（null）時完全不出現在指紋裡，舊的同步基準照樣對得上，
    // 沒用過這項設定的老師不會因為改版而整批重新上傳；雲端舊版本沒有這一項時也不會清掉這台的設定。
    const optionalKeys = new Set(['pointsQuickActions']);
    const fingerprint = values => BackupIntegrity.checksum(JSON.stringify(Object.keys(values)
        .filter(k => !(optionalKeys.has(k) && values[k] == null)).sort().map(k => [k, values[k]])));
    // 有明確異動追蹤的班級資料（與 sync-status-indicator 的 USER_DATA_KEYS 相同）。白板文字、潔牙勾選、
    // 主題等其餘鍵不會留下異動標記，所以「這台裝置有沒有未同步的變更」要以這組鍵的內容為準。
    const tracked = ['students', 'pointsHistory', 'groups', 'petSettings', 'notebookEntries', 'homeworkList', 'homeworkChecks',
        'lotteryHistory', 'classAnnouncements', 'examSubjects', 'examReminders', 'examAttendance', 'examAbsenceRecords', 'seatingConfig', 'drawnStudentIds',
        'pointsQuickActions'];
    // legacy＝v3.64.2 以前的算法（完全不含後來才加入同步的鍵）
    const trackedFingerprint = (values, legacy = false) => fingerprint(Object.fromEntries(tracked
        .filter(k => !(optionalKeys.has(k) && (legacy || values[k] == null))).map(k => [k, values[k] ?? null])));
    // 這台的追蹤資料和上次同步時一樣嗎？v3.64.4 以前寫的同步紀錄沒有 tv：新舊兩種算法任一對得上就算沒改。
    // 否則久沒開的電腦只因為本機有加扣分項目，就被當成「有修改」而不自動跟上雲端，舊版本又被清掉時只能請老師手動選（2026-11-11 實際發生）。
    // 真正的修改由異動標記（cloudSafetyDirty）先擋下，不靠這裡判斷。
    const trackedMatches = (known, values) => !!known?.tracked && (known.tracked === trackedFingerprint(values)
        || (!known.tv && known.tracked === trackedFingerprint(values, true)));
    const fromCloud = (k, remoteValues, localValues) => remoteValues[k] ?? (optionalKeys.has(k) ? (localValues?.[k] ?? null) : null);
    // 白板、潔牙、安靜挑戰紀錄：v3.64.3 起單獨改它們也會上傳、另一台會跟上。
    // 考試多日設定（examDayPresets）刻意不放：考試模組載入時會自動寫入預設值，算進來會讓每班開頁就被當成有修改。
    // 另存一份指紋（tracked2），舊的同步基準沒有這份時不強迫重傳，避免改版後每位老師每班都重跑一次同步。
    const tracked2 = ['boardNote', 'boardNoteStyle', 'boardActivity', 'boardLotteryCfg', 'brushChecked', 'quietChallengeLog'];
    const tracked2Fingerprint = values => fingerprint(Object.fromEntries(tracked2.map(k => [k, values[k] ?? null])));
    // boardValues：這台保留自己的白板等設定（沒換成雲端版本）時，以這台的內容當基準，免得下次把舊白板當成新修改傳上去
    const baseline = (token, values, boardValues = values) => JSON.stringify({ token, fingerprint: fingerprint(values), tracked: trackedFingerprint(values), tv: 2, tracked2: tracked2Fingerprint(boardValues), at: new Date().toISOString() });
    function capture(id = current()) {
        const values = {};
        for (const k of keys()) { const v = raw(keyFor(k, id)); if (v != null || !optionalKeys.has(k)) values[k] = v; }
        for (const k of core) if (values[k] == null) values[k] = '[]';
        return values;
    }
    function dataFor(values) {
        const data = { version: '1.2' };
        for (const k of keys()) if (values[k] != null) {
            try { data[k] = JSON.parse(values[k]); } catch { data[k] = values[k]; }
        }
        return data;
    }
    function ensure(values) {
        if (!BackupIntegrity.validate(dataFor(values))) throw Error('班級資料不完整，已停止同步');
    }
    function base(c) { try { return JSON.parse(raw(baseKey(c)) || 'null'); } catch { return null; } }
    function hasBaseline(id = current()) {
        try {
            const uid = window.FirebaseConfig?.getCurrentUserId?.();
            return !!uid && !!JSON.parse(raw(`cloudSafetyBase:${uid}:${id}`) || 'null');
        } catch { return false; }
    }
    function hasLocalChangeMarker(id = current()) {
        try {
            const uid = window.FirebaseConfig?.getCurrentUserId?.();
            return !!uid && !!raw(dirtyKey(uid, id));
        } catch { return false; }
    }
    function markLocalChange(id = current()) {
        try {
            const uid = window.FirebaseConfig?.getCurrentUserId?.();
            if (uid) rawSet(dirtyKey(uid, id), new Date().toISOString());
        } catch { /* 標記失敗不影響原本的本機寫入 */ }
    }
    function clearLocalChange(c, expectedFingerprint) {
        try {
            if (fingerprint(capture(c.id)) === expectedFingerprint) rawRemove(dirtyKey(c.uid, c.id));
        } catch { /* 標記清理失敗不影響同步結果 */ }
    }
    function remember(c, token, values) {
        sameAccount(c);
        localStorage.setItem(baseKey(c), baseline(token, values));
    }
    function conflict(message = '雲端版本與本機資料不同，已暫停上傳並保留本機資料。請比較兩份資料後再選擇。', details = {}) {
        const e = Error(message); e.code = 'sync-conflict';
        Object.assign(e, details);
        return e;
    }
    function syncBusy() {
        const e = Error('另一個分頁正在同步，已略過這次自動同步。');
        e.code = 'sync-busy';
        return e;
    }
    async function withSyncLock(c, task) {
        const lockName = `class-manager-cloud-sync:${c.uid}:${c.id}`;
        // Web Locks 可直接把同源分頁的完整快照上傳排成單列；不把
        // 同一台主機的競速誤判成「另一台裝置」的資料衝突。
        if (navigator.locks && typeof navigator.locks.request === 'function') {
            return navigator.locks.request(lockName, { mode: 'exclusive', ifAvailable: true }, lock => {
                if (!lock) throw syncBusy();
                return task();
            });
        }
        // Safari 舊版沒有 Web Locks 時，用短期 localStorage lease 作為
        // 保底。lease 過期可自動接管，分頁關閉也不會永久卡住同步。
        const key = `cloudSafetyLock:${c.uid}:${c.id}`;
        const owner = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        const now = Date.now();
        try {
            const currentLock = JSON.parse(raw(key) || 'null');
            if (currentLock && currentLock.expiresAt > now) throw syncBusy();
        } catch (e) {
            if (e?.code === 'sync-busy') throw e;
        }
        rawSet(key, JSON.stringify({ owner, expiresAt: now + 120000 }));
        try {
            const claimed = JSON.parse(raw(key) || 'null');
            if (!claimed || claimed.owner !== owner) throw syncBusy();
            return await task();
        } finally {
            try {
                const claimed = JSON.parse(raw(key) || 'null');
                if (claimed?.owner === owner) rawRemove(key);
            } catch { /* 儲存被封鎖時不影響同步結果 */ }
        }
    }
    async function legacy(c) {
        const values = Object.fromEntries(keys().map(k => [k, null]));
        const mapping = { students: 'students', groups: 'groups', pointsHistory: 'pointsHistory', notebooks: 'notebookEntries', homeworks: 'homeworkList', lotteryHistory: 'lotteryHistory', classAnnouncements: 'classAnnouncements' };
        let hasData = false;
        await Promise.all(Object.entries(mapping).map(async ([collection, key]) => {
            const snap = await root(c).collection(collection).get({ source: 'server' });
            if (!snap.empty) hasData = true;
            values[key] = JSON.stringify(snap.docs.map(d => { const { updatedAt, ...item } = d.data(); return { id: d.id, ...item }; }));
        }));
        const settings = { 'appSettings/pets': 'petSettings', 'appSettings/seating': 'seatingConfig', 'examData/subjects': 'examSubjects', 'examData/reminders': 'examReminders', 'examData/attendance': 'examAttendance', 'examData/absenceRecords': 'examAbsenceRecords', 'examData/dayPresets': 'examDayPresets' };
        await Promise.all(Object.entries(settings).map(async ([path, key]) => {
            const setting = await doc(c, path).get({ source: 'server' });
            if (setting.exists && setting.data().data != null) { values[key] = JSON.stringify(setting.data().data); hasData = true; }
        }));
        const checks = await root(c).collection('homeworkChecks').get({ source: 'server' });
        const lottery = await doc(c, 'appSettings/lottery').get({ source: 'server' });
        if (!checks.empty) { values.homeworkChecks = JSON.stringify(Object.fromEntries(checks.docs.map(d => [d.id, d.data().checks || {}]))); hasData = true; }
        if (lottery.exists) {
            if (lottery.data().drawnStudentIds) values.drawnStudentIds = JSON.stringify(lottery.data().drawnStudentIds);
            if (lottery.data().noRepeatLottery != null) values.noRepeatLottery = String(lottery.data().noRepeatLottery);
        }
        const [clock, prefs] = await Promise.all(['clock', 'uiPrefs'].map(k => doc(c, 'appSettings/' + k).get({ source: 'server' })));
        if (clock.exists) { const { updatedAt, ...settings } = clock.data(); values.clockSettings = JSON.stringify(settings); }
        if (prefs.exists) for (const k of globalKeys.filter(k => !['clockSettings','noRepeatLottery'].includes(k))) if (prefs.data()[k] != null) values[k] = String(prefs.data()[k]);
        return { values, token: `legacy:${fingerprint(values)}`, empty: !hasData };
    }
    const readCache = new Map();   // 帳號:班級:版本 → 已驗證的雲端內容（文字，取用時再轉成物件，避免被改到）
    async function read(id = current()) {
        // 一定要帶 code：publish() 檢查完網路後要等同步鎖（非同步）才走到這裡，這段空檔斷線
        // 若沒有 code，report() 會把它當成寵物同步失敗推播給開發者（2026-10-06 實際發生）
        if (navigator.onLine === false) throw Object.assign(Error('目前離線，請恢復連線後再讀取雲端'), { code: 'sync-offline' });
        const c = context(id), ref = doc(c, 'appSettings/syncRevision');
        const snap = await ref.get({ source: 'server' });
        if (!snap.exists) {
            const old = await legacy(c);
            // A new client may have published while the legacy collections were read.
            if ((await ref.get({ source: 'server' })).exists) return read(id);
            sameAccount(c); return { ...old, uid: c.uid, classId: c.id };
        }
        const head = snap.data();
        if (head.schema !== 1 || !Number.isSafeInteger(head.count) || head.count < 1 || head.count > 200) throw Error('雲端版本格式無法讀取，未還原');
        // 同一個版本的雲端快照內容不會變（換內容一定換 token）：讀過就不必再下載全部分段（v3.74.2）。
        // 以前每次同步、每次失敗重試都整份重新下載，紀錄多的班會多讀很多文件
        const cacheKey = `${c.uid}:${c.id}:${head.token}`;
        const hit = readCache.get(cacheKey);
        if (hit) {
            sameAccount(c);
            return { values: JSON.parse(hit), token: head.token, uid: c.uid, classId: c.id, at: head.at, empty: false };
        }
        // v3.75.4：改用 1 次集合查詢抓回全部分段，不再開 head.count（例如 21）個並發單文件監聽目標。
        // 既有 snapshotValues() 早就用同寫法，計費相同但不再放大 SDK 多目標競態；仍逐一核對編號、文件 ID 與型別。
        const partsSnap = await root(c).collection('syncSnapshots').doc(head.token).collection('parts').get({ source: 'server' });
        const ordered = new Array(head.count);
        let validCount = 0;
        for (const d of partsSnap.docs) {
            const data = d.data();
            if (!data || !Number.isSafeInteger(data.index) || data.index < 0 || data.index >= head.count
                || d.id !== String(data.index) || typeof data.text !== 'string' || ordered[data.index] !== undefined) {
                throw Error('雲端備份分段不完整，未還原');
            }
            ordered[data.index] = data.text;
            validCount++;
        }
        if (validCount !== head.count) throw Error('雲端備份分段不完整，未還原');
        const json = ordered.join('');
        if (BackupIntegrity.checksum(json) !== head.checksum) throw Error('雲端備份完整性檢查失敗，未還原');
        const payload = JSON.parse(json); ensure(payload.values);
        if (payload.classId !== c.id) throw Error('雲端班級不符，未還原');
        sameAccount(c);
        readCache.set(cacheKey, JSON.stringify(payload.values));
        while (readCache.size > 6) readCache.delete(readCache.keys().next().value);
        return { values: payload.values, token: head.token, uid: c.uid, classId: c.id, at: head.at, empty: false };
    }
    async function publish(id = current(), options = {}) {
        if (navigator.onLine === false) throw Object.assign(Error('已存本機，恢復連線後再同步'), { code: 'sync-offline' });
        // 這一班開機時有資料讀不出來（畫面先用空白代替）：不上傳，避免空白蓋掉雲端的完整資料（v3.71.1）
        if (window.LocalDataHold?.has?.(id)) throw Object.assign(Error('這一班有資料讀不出來，已暫停上傳，避免蓋掉雲端的完整資料'), { code: 'sync-local-corrupt' });
        const c = writeContext(id);
        let autoMerged = null;
        // retried：上傳途中被別的裝置搶先寫入，重新讀雲端再走一次完整流程（只重試一次）
        const attempt = async (retried = false) => {
            // 等鎖的期間可能斷線：在讀雲端前再確認一次，維持「已存本機」的說法
            if (navigator.onLine === false) throw Object.assign(Error('已存本機，恢復連線後再同步'), { code: 'sync-offline' });
            let values = capture(id); ensure(values);
            const remote = options.allowRemoteOverwrite || retried
                ? await read(id)
                : (options.remote || await read(id));
            const known = base(c);
            let before = fingerprint(values);
            const matchesRemote = !remote.empty && before === fingerprint(remote.values);
            // 舊版客戶端把資料直接寫在 students/pointsHistory 等集合，尚未有
            // syncRevision。只要本機內容與這份舊雲端快照完全相同，就能把它
            // 安全升級成不可變快照；若內容不同，仍照原流程阻擋並要求比較。
            const canAdoptLegacy = !remote.empty
                && String(remote.token || '').startsWith('legacy:')
                && matchesRemote;
            // 一鍵同步是在老師已確認覆蓋後執行；仍在同一個分頁鎖內
            // 重新讀取雲端，避免另一個同源分頁的舊讀取造成假衝突。
            let upgradedLegacy = false;
            let expected = options.allowRemoteOverwrite
                ? (remote.empty ? undefined : remote.token)
                : (Object.hasOwn(options, 'expectedToken') ? options.expectedToken : (known?.token || (canAdoptLegacy ? remote.token : undefined)));
            // revision token 可能因另一個分頁重送相同快照而改變；若完整內容
            // 指紋一致，這不是資料衝突。直接採用最新 token，避免要求老師
            // 比較兩份完全相同的資料。舊版集合升級仍須走下方發布流程。
            if (matchesRemote && !canAdoptLegacy) {
                remember(c, remote.token, values);
                clearLocalChange(c, before);
                delete conflicts[recoveryKey(c)];
                localStorage.setItem('lastSyncTime', new Date().toISOString());
                window.SyncStatusIndicator?.updateStateBasedOnSync();
                return true;
            }
            if (!remote.empty && expected !== remote.token && !options.allowRemoteOverwrite && !Object.hasOwn(options, 'expectedToken')
                && String(remote.token || '').startsWith('legacy:') && supersedesLegacy(values, remote.values)
                && await keepLegacyCopy(c, remote)) {
                // 雲端只有舊版程式留下的資料（沒有同步版本），而且每一筆在本機都找得到：本機是較新的版本。
                // 雲端舊資料已另存一份，原集合也不會被改動，所以直接升級成第一份快照，不必請老師手動比較。
                expected = remote.token;
                upgradedLegacy = true;
            }
            if (!remote.empty && expected !== remote.token) {
                // 沒有本機同步基準時，無法證明是另一台裝置改了雲端：
                // 常見情境是舊版集合資料第一次升級，或新裝置首次拿到
                // 既有班級。仍然停車並要求老師比較，但只留底不即時
                // webhook，避免把正常的首次資料分歧當成系統錯誤。
                const hasKnownBaseline = !!known?.token;
                const explicitlyConfirmed = Object.hasOwn(options, 'expectedToken') || options.allowRemoteOverwrite === true;
                let mergeBlock = '';
                // 這台從來沒有同步基準（例如在同步版本機制上線前就和雲端分岔的教室電腦）：和「共同舊版本已被清理」
                // 是同一種處境，用同一套無基準規則判斷（withoutBase），能確定的才自動處理，其餘照舊交給老師。
                // 以前這種情況一律停車，而且不即時通知，一位老師的兩台電腦各卡了 2 個班、最久從 10/5 起沒上傳過（2026-11-25）。
                const noBaseline = !hasKnownBaseline && !String(remote.token || '').startsWith('legacy:');
                // 只有同步流程會要求合併（autoMerge）：學期封存等其他呼叫者遇到差異仍要停下來
                if (options.autoMerge && (hasKnownBaseline || noBaseline) && !explicitlyConfirmed) {
                    // 目前開著的班要等安靜的時機：合併後必須重新載入，才不會被模組手上的舊資料寫回去
                    if (id === current() && options.autoMerge !== 'now') { mergeWaiting.add(recoveryKey(c)); throw Object.assign(Error('等老師告一段落再合併'), { code: 'sync-merge-deferred' }); }
                    const result = hasKnownBaseline ? await threeWay(c, known, values, remote) : await withoutBase(c, values, remote);
                    mergeBlock = result.block || '';
                    if (result.values) {
                        if (fingerprint(capture(id)) !== before) throw syncBusy();   // 比對期間老師又有新操作，下次重新比對
                        autoMerged = { added: result.added, newCloud: result.newCloud };
                        const ops = keys().map(k => [keyFor(k, c.id), result.values[k] ?? null]);
                        ops.push([baseKey(c), baseline(remote.token, remote.values)]);
                        const openClass = current(), openDirty = raw(dirtyKey(c.uid, openClass));
                        if (!window.SafeStorage.writeRaw(ops, { context: '自動合併雲端版本' })) throw conflict(undefined, { notify: true, source: 'cloud-divergence', mergeBlock: 'local-write' });
                        // 寫入偵測只認得目前開著的班：背景合併別班時不能把它誤標成有變更
                        if (openClass !== c.id && !openDirty) rawRemove(dirtyKey(c.uid, openClass));
                        delete conflicts[recoveryKey(c)];
                        // 本機沒有比雲端多的內容：等於已經跟上雲端，不用再上傳一份
                        if (!result.added) {
                            clearLocalChange(c, fingerprint(result.values));
                            localStorage.setItem('lastSyncTime', new Date().toISOString());
                            announceMerge(c, autoMerged);
                            return true;
                        }
                        // 目前開著的班、合併帶進了別台的內容：這一頁各個功能手上還是合併前的舊資料。
                        // 以前先花幾秒上傳、傳完才重新載入，這幾秒內老師改座號、勾作業、寫聯絡簿，
                        // 舊資料會整包寫回去，把別台剛併進來的內容洗掉（2026-11-23 全站檢測）。
                        // 改成合併結果一寫進本機就立刻重新載入；合併後的內容仍標記為待上傳，重新載入後接著上傳。
                        if (c.id === current() && result.newCloud) {
                            announceMerge(c, autoMerged);
                            throw Object.assign(Error('已合併其他裝置的更新，重新整理後接著上傳'), { code: 'sync-merge-deferred', reloading: true });
                        }
                        values = result.values; before = fingerprint(values); expected = remote.token;
                    }
                }
                if (expected !== remote.token) throw conflict(undefined, {
                    mergeBlock,
                    notify: hasKnownBaseline || explicitlyConfirmed,
                    source: hasKnownBaseline || explicitlyConfirmed
                        ? 'cloud-divergence'
                        : (String(remote.token || '').startsWith('legacy:') ? 'legacy-divergence' : 'unverified-divergence')
                });
            }
            if (expected === remote.token && matchesRemote && !canAdoptLegacy) { remember(c, remote.token, values); clearLocalChange(c, before); return true; }
            const token = crypto.randomUUID(), json = JSON.stringify({ schema: 1, classId: id, values });
            const parts = BackupIntegrity.split(json, 60000), count = parts.length;
            if (count > 200) throw Error('資料量超過單次同步範圍，請先匯出 Excel 保存');
            // Stage immutable parts. Interrupted/conflicting attempts cannot replace the current head.
            for (let start = 0; start < count; start += 20) {
                const batch = c.db.batch();
                for (let i = start; i < Math.min(start + 20, count); i++) batch.set(root(c).collection('syncSnapshots').doc(token).collection('parts').doc(String(i)), { index: i, text: parts[i] });
                await batch.commit();
            }
            sameAccount(c);
            const ref = doc(c, 'appSettings/syncRevision');
            try {
                await c.db.runTransaction(async tx => {
                    const latest = await tx.get(ref);
                    if ((latest.exists ? latest.data().token : remote.token) !== remote.token) {
                        throw conflict(undefined, { notify: true, source: 'cloud-divergence' });
                    }
                    tx.set(ref, { schema: 1, token, previous: latest.exists ? latest.data().token : null, count, checksum: BackupIntegrity.checksum(json), at: new Date().toISOString(), students: dataFor(values).students.length, pointsHistory: dataFor(values).pointsHistory.length });
                });
            } catch (error) {
                // 版本頭在讀取與提交之間改變時，再取一次完整快照比對。
                // 其他分頁／裝置可能只是把完全相同的內容換成新 token；
                // 這種競速可安全採用最新 token，避免誤報衝突。內容不同
                // 或無法重新讀取時，仍維持原本的安全停車行為。
                if (error?.code === 'sync-conflict') {
                    try {
                        const latest = await read(id);
                        if (!latest.empty && fingerprint(latest.values) === before) {
                            remember(c, latest.token, values);
                            clearLocalChange(c, before);
                            localStorage.setItem('lastSyncTime', new Date().toISOString());
                            window.SyncStatusIndicator?.updateStateBasedOnSync();
                            return true;
                        }
                    } catch { /* 讀取不完整或離線時不可推定資料相同 */ }
                    // 內容不同：別的裝置剛好在這次上傳途中寫入。要求自動合併的同步重讀雲端再走一次，
                    // 交給上面的合併／等待安靜時機流程，不要直接當成衝突推播打擾老師（2026-11-09 實際發生）
                    const explicit = Object.hasOwn(options, 'expectedToken') || options.allowRemoteOverwrite === true;
                    if (options.autoMerge && !retried && !explicit && known?.token) return attempt(true);
                }
                throw error;
            }
            remember(c, token, values);
            clearLocalChange(c, before);
            localStorage.setItem('lastSyncTime', new Date().toISOString());
            delete conflicts[recoveryKey(c)];
            mergeWaiting.delete(recoveryKey(c));
            if (autoMerged) announceMerge(c, autoMerged);
            if (upgradedLegacy) {
                try { window.UsageNotify?.syncUpgrade?.({ classId: c.id, className: classNameFor(c.id), students: dataFor(values).students.length }); }
                catch (e) { /* 戰報統計失敗不影響同步 */ }
            }
            // Changes made during upload retain a different fingerprint and remain pending.
            window.SyncStatusIndicator?.updateStateBasedOnSync();
            return true;
        };
        return withSyncLock(c, () => attempt());
    }
    /**
     * 雲端舊版資料的每一筆（以編號判斷）本機都有，才算本機取代得了它。內容不比對：本機本來就會比雲端多出後續的加分與修改。
     * 雲端有本機沒有的資料時，代表另一處改過它，維持原本的比較流程。
     */
    function supersedesLegacy(local, remote) {
        try {
            for (const k of ['students', 'pointsHistory', 'notebookEntries', 'homeworkList', 'lotteryHistory']) {
                if (remote[k] == null) continue;
                const mine = new Set(JSON.parse(local[k] || '[]').map(item => String(item?.id)));
                if (JSON.parse(remote[k]).some(item => !mine.has(String(item?.id)))) return false;
            }
            return true;
        } catch { return false; }
    }
    /** 自動升級前把雲端舊資料存進本機還原區；存不進去就回傳 false，改走手動比較。 */
    async function keepLegacyCopy(c, remote) {
        try {
            await window.LocalRecovery.put(`legacy-cloud:${c.uid}:${c.id}`, { savedAt: new Date().toISOString(), classId: c.id, values: remote.values });
            return true;
        } catch { return false; }
    }
    /** 讀出老師上次同步時的共同版本。快照被清理（被取代超過 14 天）或內容對不上時回傳 null。 */
    async function snapshotValues(c, known) {
        const snap = await root(c).collection('syncSnapshots').doc(known.token).collection('parts').get({ source: 'server' });
        if (snap.empty) return null;
        const parts = snap.docs.map(d => d.data()).sort((a, b) => a.index - b.index);
        if (parts.some((p, i) => p.index !== i || typeof p.text !== 'string')) return null;
        const payload = JSON.parse(parts.map(p => p.text).join(''));
        return payload.classId === c.id && fingerprint(payload.values) === known.fingerprint ? payload.values : null;
    }
    /** 兩邊都兌換過時，個別看都夠扣，合起來可能超支：這要老師決定，不能自動變成負數。 */
    function overdrawn(merged, local, remote) {
        const data = dataFor(merged), a = dataFor(local), b = dataFor(remote);
        const coins = (source, student) => window.ClassPets.coinsFor(student.id, source.pointsHistory, Number(student.petCarryCoins) || 0);
        return data.students.some(s => coins(data, s) < 0 && coins(a, s) >= 0 && coins(b, s) >= 0);
    }
    /**
     * big 是否完整包含 small 的每一筆紀錄（以編號判斷）。加扣分、抽籤明細寫入後不會再改，所以連內容也要一樣，
     * 才能確定 small 只是 big 的較舊版本；學生、聯絡簿等本來就會被編輯的資料只看編號。
     */
    function containsRecords(big, small) {
        try {
            for (const k of ['students', 'pointsHistory', 'notebookEntries', 'homeworkList', 'lotteryHistory']) {
                const a = JSON.parse(big[k] || '[]'), b = JSON.parse(small[k] || '[]');
                if (!Array.isArray(a) || !Array.isArray(b)) return false;
                const mine = new Map(a.map(item => [String(item?.id), item]));
                for (const item of b) {
                    if (item?.id == null || !mine.has(String(item.id))) return false;
                    if ((k === 'pointsHistory' || k === 'lotteryHistory') && JSON.stringify(mine.get(String(item.id))) !== JSON.stringify(item)) return false;
                }
            }
            return true;
        } catch { return false; }
    }
    /**
     * 共同舊版本已被清理（這台超過 14 天沒同步成功）：沒有基準就不能逐欄合併，但若其中一邊的紀錄完整包含另一邊，
     * 另一邊只是較舊的版本，採用較完整的一邊即可（2026-11-16 馮老師的教室電腦每次打開都卡在這裡，持續一個多月）。
     * 兩邊各自有對方沒有的紀錄、或紀錄完全相同只差在內容，仍然看不出誰對，交給老師。被取代的一邊先存進本機還原區。
     */
    async function withoutBase(c, values, remote) {
        const localWins = containsRecords(values, remote.values), remoteWins = containsRecords(remote.values, values);
        if (localWins === remoteWins) return localWins ? { block: 'no-base' } : unionWithoutBase(c, values, remote);
        // 雲端的紀錄比較少，也可能是另一台做過學期封存或清空紀錄：看不出來就不整份採用這台（否則封存會被悄悄復原）
        if (localWins && window.CloudMerge?.remoteLooksCleared?.(values, remote.values) !== false) return { block: 'no-base' };
        const loser = localWins ? remote.values : values;
        try { await window.LocalRecovery.put(`no-base:${c.uid}:${c.id}`, { version: '1.2', classId: c.id, exportDate: new Date().toISOString(), replaced: localWins ? 'cloud' : 'local', ...dataFor(loser) }); }
        catch { return { block: 'no-recovery' }; }
        const merged = {};
        for (const k of keys()) merged[k] = localWins || globalKeys.includes(k) ? (values[k] ?? null) : fromCloud(k, remote.values, values);
        ensure(merged);
        const shared = keys().filter(k => !globalKeys.includes(k));
        return {
            values: merged,
            added: shared.some(k => (merged[k] ?? null) !== (remote.values[k] ?? null)),
            newCloud: shared.some(k => (merged[k] ?? null) !== (values[k] ?? null))
        };
    }
    /**
     * 兩邊各有對方沒有的紀錄：以雲端為主，補上這台多出來的加扣分與抽籤紀錄（條件見 CloudMerge.unionWithoutBase）。
     * 這台原本的整份資料先存進本機還原區，存不了就不合併。
     */
    async function unionWithoutBase(c, values, remote) {
        const result = window.CloudMerge?.unionWithoutBase?.(values, remote.values);
        if (!result?.ok) return { block: 'no-base' };
        const merged = {};
        for (const k of keys()) merged[k] = globalKeys.includes(k) ? (values[k] ?? null)
            : Object.hasOwn(result.changes, k) ? result.changes[k] : fromCloud(k, remote.values, values);
        if (typeof window.ClassPets?.coinsFor !== 'function' || overdrawn(merged, values, remote.values)) return { block: 'coins' };
        try { await window.LocalRecovery.put(`no-base:${c.uid}:${c.id}`, { version: '1.2', classId: c.id, exportDate: new Date().toISOString(), replaced: 'local-merged', ...dataFor(values) }); }
        catch { return { block: 'no-recovery' }; }
        ensure(merged);
        return { values: merged, added: true, newCloud: true };
    }
    /** @returns {Promise<{values?:Object, added?:boolean, newCloud?:boolean, block?:string}>} */
    async function threeWay(c, known, values, remote) {
        if (String(remote.token || '').startsWith('legacy:')) return { block: 'legacy' };
        let base = null;
        try { base = await snapshotValues(c, known); }
        catch (e) { if (isOfflineWait(e)) throw e; }
        if (!base) return withoutBase(c, values, remote);
        const result = window.CloudMerge.mergeValues(base, values, remote.values, keys(), globalKeys);
        if (!result.ok) return { block: result.path };
        if (typeof window.ClassPets?.coinsFor !== 'function' || overdrawn(result.values, values, remote.values)) return { block: 'coins' };
        ensure(result.values);
        try { await window.LocalRecovery.put(`auto-merge:${c.uid}:${c.id}`, { version: '1.2', classId: c.id, exportDate: new Date().toISOString(), ...dataFor(values) }); }
        catch { return { block: 'no-recovery' }; }
        const shared = keys().filter(k => !globalKeys.includes(k));
        return {
            values: result.values,
            added: shared.some(k => (result.values[k] ?? null) !== (remote.values[k] ?? null)),
            newCloud: shared.some(k => (result.values[k] ?? null) !== (values[k] ?? null))
        };
    }
    /** 老師不用處理，但要讓老師知道發生過：留底進每日戰報；目前開著的班交給 CloudFastForward 重新載入。 */
    function announceMerge(c, merged) {
        mergeWaiting.delete(recoveryKey(c));
        window.SyncStatusIndicator?.updateStateBasedOnSync();
        const name = classNameFor(c.id) || (c.id === 'default' ? '預設班級' : c.id);
        try { window.UsageNotify?.dataAction?.('sync_auto_merge', `${name}｜${merged.added ? '兩邊都有更新' : '本機已跟上雲端'}`); }
        catch (e) { /* 戰報統計失敗不影響同步 */ }
        if (c.id !== current()) {
            if (merged.added) window.NotificationSystem?.success?.(`☁️ 「${name}」班已自動合併其他裝置的更新`);
            return;
        }
        if (merged.newCloud) window.dispatchEvent(new CustomEvent('cloud-auto-merged', { detail: { classId: c.id } }));
    }
    /** 背景同步要不要處理這班：沒有異動標記、班級資料也和上次同步相同，代表這台沒有東西要上傳。 */
    function needsUpload(id = current()) {
        if (status(id) !== 'pending') return false;
        const c = context(id), known = base(c);
        if (raw(dirtyKey(c.uid, c.id))) return true;
        const local = capture(id);
        if (known?.tracked2 && known.tracked2 !== tracked2Fingerprint(local)) return true;
        return !trackedMatches(known, local);
    }
    async function checkpoint(id = current()) {
        const uid = window.FirebaseConfig?.getCurrentUserId() || 'local';
        const value = { version: '1.2', classId: id, exportDate: new Date().toISOString(), ...dataFor(capture(id)) };
        await window.LocalRecovery.put(`${uid}:${id}`, value);
    }
    async function restore(remote) {
        const c = context(remote.classId);
        if (c.uid !== remote.uid) throw Error('登入帳號已改變，未還原');
        ensure(remote.values);
        const before = fingerprint(capture(c.id));
        await checkpoint(c.id);
        sameAccount(c);
        if (fingerprint(capture(c.id)) !== before) throw Error('備份期間本機資料已改變，請重新預覽還原');
        const localNow = capture(c.id);
        const ops = keys().map(k => [keyFor(k, c.id), fromCloud(k, remote.values, localNow)]);
        ops.push([baseKey(c), baseline(remote.token, remote.values)]);
        if (!window.SafeStorage.writeRaw(ops, { context: '完整還原班級資料' })) return false;
        window.LocalDataHold?.clear?.(c.id);   // 已換成雲端的完整資料，恢復這一班的同步
        clearLocalChange(c, fingerprint(remote.values));
        if (current() === c.id) refreshMemory(remote.values);
        delete conflicts[recoveryKey(c)];
        return true;
    }
    function refreshMemory(values) {
        const data = dataFor(values);
        for (const k of ['students', 'groups', 'pointsHistory', 'notebookEntries', 'homeworkList', 'lotteryHistory']) window[k] = data[k] || [];
        window.homeworkChecks = data.homeworkChecks || {};
        for (const fn of ['renderStudents', 'renderGroups', 'renderNotebook', 'renderHomework', 'renderLotteryHistory']) if (typeof window[fn] === 'function') window[fn]();
        window.ClassPets?.prepare(); window.ClassPets?.render();
    }
    /**
     * 自動快轉：這台裝置的班級資料自上次同步後沒有任何變更，而雲端已被其他裝置更新時，直接換成雲端版本，
     * 讓老師換裝置後不必手動還原，也不會因為在舊資料上編輯而撞上同步衝突。
     *
     * 只在能「證明」本機沒有未同步變更時才動手：沒有異動標記，且內容與上次同步的指紋相同。未登入時所做的
     * 編輯不會留下異動標記，所以一定要比對內容，不能只看標記。只要有任何變更就不動，交給既有的比較流程。
     * 被換掉的本機內容與上次同步的雲端版本相同，沒有獨有資料，因此不覆寫「還原前副本」（那份可能更珍貴）。
     *
     * @param {string} [id] 班級
     * @param {{dryRun?: boolean}} [options] dryRun 只回報雲端是否較新，不寫入
     * @returns {Promise<'updated'|'newer'|'current'|'local-changes'|'no-baseline'|'skipped'>}
     */
    async function fastForward(id = current(), options = {}) {
        if (navigator.onLine === false) return 'skipped';
        const c = context(id), known = base(c);
        const blank = values => tracked.every(k => values[k] == null || ['', '[]', '{}', 'null'].includes(values[k]));
        // 整份內容都沒變 → 可以整份換成雲端版本；只有追蹤資料沒變（例如這台改過白板文字或主題）→ 只換追蹤資料，
        // 其餘保留這台裝置的內容。舊版基準沒有 tracked 指紋，只能用整份內容判斷。
        const cleanScope = () => {
            if (raw(dirtyKey(c.uid, c.id))) return null;
            const local = capture(c.id);
            // 沒有同步基準：只有這台完全沒有這個班的資料時（名冊剛從雲端帶進來、從沒開過）才接手雲端版本；
            // 主題、時鐘等裝置偏好維持這台的設定。
            if (!known?.token) return blank(local) ? { local, scope: keys().filter(k => !globalKeys.includes(k)) } : null;
            if (fingerprint(local) === known.fingerprint) return { local, scope: keys() };
            if (trackedMatches(known, local)) {
                // 白板等設定這台沒改過（指紋對得上）就一起換成雲端版本；舊基準沒有這份指紋時維持保留這台的內容
                const boardClean = known.tracked2 && tracked2Fingerprint(local) === known.tracked2;
                return { local, scope: boardClean ? [...tracked, ...tracked2] : tracked };
            }
            return null;
        };
        if (!cleanScope()) return known?.token ? 'local-changes' : 'no-baseline';
        const head = await doc(c, 'appSettings/syncRevision').get({ source: 'server' });
        if (!head.exists) return known?.token ? 'current' : 'no-baseline';
        if (head.data().token === known?.token) return 'current';
        if (options.dryRun) return 'newer';
        return withSyncLock(c, async () => {
            const remote = await read(c.id);
            if (remote.empty || String(remote.token || '').startsWith('legacy:')) return 'skipped';
            const state = cleanScope();   // 下載期間老師可能已經開始操作
            if (!state || base(c)?.token !== known?.token) return 'local-changes';
            sameAccount(c);
            const changed = state.scope.some(k => fromCloud(k, remote.values, state.local) !== (state.local[k] ?? null));
            const ops = state.scope.map(k => [keyFor(k, c.id), fromCloud(k, remote.values, state.local)]);
            ops.push([baseKey(c), baseline(remote.token, remote.values, state.scope.includes(tracked2[0]) ? remote.values : state.local)]);
            if (!window.SafeStorage.writeRaw(ops, { context: '自動更新為雲端最新版本' })) return 'skipped';
            delete conflicts[recoveryKey(c)];
            if (changed && current() === c.id) refreshMemory(capture(c.id));
            return changed ? 'updated' : 'current';
        });
    }
    const conflicts = {}, mergeBlocks = {}, mergeWaiting = new Set();
    function conflictIds() {
        try {
            const prefix = `${window.FirebaseConfig.getCurrentUserId()}:`;
            return Object.keys(conflicts).filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length));
        } catch { return []; }
    }
    function isMergeWaiting(id = current()) {
        try { return mergeWaiting.has(recoveryKey(context(id))); } catch { return false; }
    }
    function status(id = current()) {
        try {
            const c = context(id);
            if (conflicts[recoveryKey(c)]) return 'conflict';
            const known = base(c), local = capture(id);
            if (known?.fingerprint === fingerprint(local)) return 'synced';
            // 只差在這台電腦的偏好（主題、時鐘樣式…）不算「還沒同步」：以前只改裝置偏好就一直亮黃燈（v3.74.2）。
            // 判斷方式和背景同步決定要不要上傳的 needsUpload 相同
            if (!raw(dirtyKey(c.uid, c.id)) && trackedMatches(known, local)
                && (!known.tracked2 || known.tracked2 === tracked2Fingerprint(local))) return 'synced';
            return 'pending';
        } catch { return 'offline'; }
    }
    function download(data, name) {
        const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
        const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    const BLOCK_LABELS = {
        coins: '兩邊都有兌換，合併後金幣會變成負數。', 'no-base': '這台太久沒有同步，已找不到兩邊共同的舊版本。', legacy: '雲端是舊版程式留下的資料。',
        students: '同一位學生的資料兩邊改得不一樣。', pointsHistory: '同一筆紀錄兩邊改得不一樣。', groups: '小組資料兩邊改得不一樣。', petSettings: '寵物或商店設定兩邊改得不一樣。',
        seatingConfig: '座位表兩邊改得不一樣。', homeworkList: '作業資料兩邊改得不一樣。', homeworkChecks: '作業繳交狀態兩邊改得不一樣。',
        drawnStudentIds: '抽籤名單兩邊改得不一樣。', brushChecked: '潔牙勾選兩邊改得不一樣。'
    };
    const conflictTarget = () => { const ids = conflictIds(); return ids.includes(current()) || !ids.length ? current() : ids[0]; };
    async function showConflict(id = conflictTarget()) {
        const c = context(id), remote = await read(id), localValues = capture(id), local = dataFor(localValues);
        const previewFingerprint = fingerprint(localValues);
        const checkPreview = () => { sameAccount(c); if (fingerprint(capture(id)) !== previewFingerprint) throw Error('本機資料已改變，請關閉後重新比較'); };
        const dialog = document.createElement('dialog'); dialog.className = 'cloud-conflict';
        const header = document.createElement('div'); header.className = 'cloud-conflict-header';
        const title = document.createElement('h2'); title.textContent = `「${classNameFor(id) || (id === 'default' ? '預設班級' : id)}」班需要你選擇要保留的版本`;
        const dismiss = () => { dialog.close(); dialog.remove(); };
        const closeButton = document.createElement('button'); closeButton.type = 'button'; closeButton.className = 'cloud-conflict-close'; closeButton.textContent = '關閉'; closeButton.setAttribute('aria-label', '關閉同步衝突視窗'); closeButton.title = '關閉視窗，稍後再處理'; closeButton.onclick = dismiss;
        header.append(title, closeButton);
        const text = document.createElement('p'); text.textContent = `本機：${local.students.length} 位學生、${local.pointsHistory.length} 筆紀錄；雲端：${dataFor(remote.values).students.length} 位學生、${dataFor(remote.values).pointsHistory.length} 筆紀錄。系統已先試過自動合併，這次無法判斷：${BLOCK_LABELS[String(mergeBlocks[recoveryKey(c)] || '').split('.')[0]] || '兩邊有改到相同的內容。'}請依照下方 3 個步驟處理。`;
        const note = document.createElement('p'); note.className = 'cloud-conflict-note'; note.setAttribute('role', 'status');
        const steps = document.createElement('ol'); steps.className = 'cloud-conflict-steps';
        const step1 = document.createElement('li'); step1.textContent = '下載兩份備份，先把成果留在電腦裡。';
        const step2 = document.createElement('li'); step2.textContent = '勾選已下載，確認你要保留的版本。';
        const step3 = document.createElement('li'); step3.textContent = '選擇本機或雲端版本繼續使用。';
        steps.append(step1, step2, step3);
        const backupTitle = document.createElement('h3'); backupTitle.textContent = '步驟 1｜先下載備份'; backupTitle.className = 'cloud-conflict-section-title';
        const backupActions = document.createElement('div'); backupActions.className = 'cloud-conflict-actions cloud-conflict-backups';
        const decisionTitle = document.createElement('h3'); decisionTitle.textContent = '步驟 3｜選擇要保留的版本'; decisionTitle.className = 'cloud-conflict-section-title';
        const actions = document.createElement('div'); actions.className = 'cloud-conflict-actions cloud-conflict-decisions'; let localDownloaded = false, cloudDownloaded = false, backedUp = false;
        const button = (label, fn) => { const b = document.createElement('button'); b.textContent = label; b.onclick = async () => { b.disabled = true; try { await fn(); } catch (e) { note.textContent = e.message; } finally { b.disabled = false; } }; actions.append(b); return b; };
        const localButton = button('下載本機備份', () => { download({ ...local, exportDate: new Date().toISOString() }, '班級成果_本機.json'); localDownloaded = true; localButton.textContent = '✓ 本機備份已下載'; localButton.classList.add('is-done'); updateDecisions(); });
        const cloudButton = button('下載雲端備份', () => { download({ ...dataFor(remote.values), exportDate: remote.at || new Date().toISOString() }, '班級成果_雲端.json'); cloudDownloaded = true; cloudButton.textContent = '✓ 雲端備份已下載'; cloudButton.classList.add('is-done'); updateDecisions(); });
        backupActions.append(localButton, cloudButton);
        const ackTitle = document.createElement('h3'); ackTitle.textContent = '步驟 2｜確認備份'; ackTitle.className = 'cloud-conflict-section-title';
        const ack = document.createElement('label'); ack.className = 'cloud-conflict-ack'; const check = document.createElement('input'); check.type = 'checkbox'; check.onchange = () => { backedUp = check.checked; updateDecisions(); }; ack.append(check, ' 我已確認兩份備份已下載，並選好要保留的版本');
        const decisionHelp = document.createElement('p'); decisionHelp.className = 'cloud-conflict-help'; decisionHelp.textContent = '完成前兩步後，下面的選項才會開啟。';
        const keepLocal = button('保留本機並上傳', async () => { checkPreview(); await publish(id, { expectedToken: remote.token }); note.textContent = '已保留本機並同步'; dialog.close(); dialog.remove(); });
        const keepCloud = button('使用雲端並保留本機副本', async () => { checkPreview(); if (await restore(remote)) { note.textContent = '已還原雲端；原本機資料已保留在還原前副本'; dialog.close(); dialog.remove(); } });
        actions.append(keepLocal, keepCloud);
        const updateDecisions = () => { const ready = localDownloaded && cloudDownloaded && backedUp; keepLocal.disabled = !ready; keepCloud.disabled = !ready; decisionHelp.textContent = ready ? '已完成確認，請選擇要繼續使用的版本。' : '請先下載本機與雲端備份，再勾選上方確認框。'; decisionHelp.classList.toggle('is-ready', ready); };
        updateDecisions();
        const cancel = button('關閉，稍後處理', dismiss); cancel.className = 'cloud-conflict-cancel';
        dialog.append(header, text, steps, backupTitle, backupActions, ackTitle, ack, decisionTitle, decisionHelp, actions, cancel, note); document.body.append(dialog); dialog.showModal(); dialog.addEventListener('cancel', () => dialog.remove());
    }
    function classNameFor(id) {
        try {
            const profile = JSON.parse(localStorage.getItem('classProfiles') || '[]').find(p => String(p.id) === String(id));
            return profile?.name || '';
        } catch { return ''; }
    }
    // Firestore 自己判定離線時的錯誤（code 'unavailable'），措辭與 SDK 9.22.0 原文一致
    const FIRESTORE_OFFLINE = [
        /^Failed to get document because the client is offline\.?$/i,
        /^Failed to get documents? from server\.\s*\(However, (this document does|these documents may) exist in the local cache\./i
    ];
    function isOfflineWait(error) {
        if (error?.code === 'sync-offline') return true;
        if (error?.code !== 'unavailable') return false;
        return navigator.onLine === false || FIRESTORE_OFFLINE.some(re => re.test(String(error?.message || '')));
    }
    let clientBroken = false;
    function isFirestoreAssertion(error) {
        return !!(window.FirebaseConfig?.isFirestoreAssertion?.(error)
            || /FIRESTORE\s*\(\d+\.\d+\.\d+\)\s*INTERNAL ASSERTION FAILED:\s*Unexpected state/i.test(String(error?.message || '')));
    }
    function isClientBroken() { return clientBroken; }
    function report(error, id, silent) {
        // 同源分頁已在同步時，這次只是被鎖略過，不是需要老師處理的錯誤。
        if (error?.code === 'sync-busy' || error?.code === 'sync-merge-deferred') return;
        // 本機資料讀不出來而暫停上傳：背景同步不吵老師；老師自己按同步時說明原因，並讓老師決定要不要以這台為準
        if (error?.code === 'sync-local-corrupt') {
            if (silent) return;
            let useLocal = false;
            try {
                useLocal = window.confirm('這一班之前有資料讀不出來，為了不蓋掉雲端的完整資料，已先暫停上傳。\n\n'
                    + '建議按「取消」，再到「備份」分頁按「從雲端取回」或匯入備份檔。\n\n'
                    + '如果確定要以這台目前的資料為準，請按「確定」，之後就會恢復同步。');
            } catch (e) { /* 無法顯示確認框時維持暫停 */ }
            if (useLocal) {
                window.LocalDataHold?.clear?.(id || current());
                window.NotificationSystem?.success?.('已恢復這一班的同步，請再按一次同步');
            } else {
                window.NotificationSystem?.warning?.('這一班暫停上傳中：請到「備份」分頁從雲端取回或匯入備份檔');
            }
            return;
        }
        if (isOfflineWait(error) && error?.code !== 'sync-offline') {
            error = Object.assign(Error('目前離線，恢復連線後會再同步'), { code: 'sync-offline' });
        }
        // 頁面從瀏覽器暫存恢復後 Firestore 已自行關閉：資料都還在本機，
        // 重新整理頁面就能恢復同步，不是寵物程式故障，不推播。
        if (window.FirebaseConfig?.isClientTerminated?.(error)) {
            clientBroken = true;
            window.SyncStatusIndicator?.setState('disconnected');
            if (!silent) window.NotificationSystem?.warning?.('雲端連線已暫停，資料已存在這台裝置；重新整理頁面後會繼續同步');
            return;
        }
        // Firestore SDK 內部狀態斷言：該分頁的 Firestore 佇列已無法繼續，但本機資料完好；
        // 標記連線失效讓自動同步停手，提醒老師重新整理，不誤報成寵物系統操作失敗。
        if (isFirestoreAssertion(error)) {
            clientBroken = true;
            window.SyncStatusIndicator?.setState('disconnected');
            if (!silent) window.NotificationSystem?.warning?.('雲端連線狀態異常，資料已存在這台裝置；重新整理頁面後會繼續同步');
            return;
        }
        // 同步途中這台已經不是 Google 登入（登出、登入過期後換成匿名訪客）：寫入被資料庫規則擋下是預期的，
        // 資料都還在這台、等老師重新登入就會上傳，不是寵物系統故障（2026-12-02 08:01、08:43 兩張匿名
        // 「Missing or insufficient permissions」卡）。Google 帳號被擋仍照常通報。
        if (error?.code === 'permission-denied' && !window.FirebaseConfig?.canWriteCloud?.()) {
            error = Object.assign(Error('登入 Google 才會雲端備份與跨裝置同步；目前資料只存在這台裝置'), { code: 'sync-auth-required' });
        }
        // 可恢復的前置條件不代表寵物操作失敗；保留所有待同步資料。
        if (error?.code === 'sync-auth-required' || error?.code === 'sync-offline') {
            window.SyncStatusIndicator?.setState(error.code === 'sync-offline' ? 'disconnected' : 'offline');
            if (!silent) window.NotificationSystem?.warning?.(error.message);
            return;
        }
        // 完整快照差異是預期的安全停車，不是寵物程式故障。
        // 仍保留同步事件與比較視窗；是否即時打擾由 publish 判斷
        // 是否已有同步基準，避免首次升級的舊雲端差異洗版。
        if (error?.code === 'sync-conflict') {
            try {
                window.UsageNotify?.syncConflict?.(
                    error?.message || '雲端版本與本機資料不同，請比較兩份資料後再選擇。',
                    {
                        classId: id || current(),
                        // 通知卡片只看得到班級代碼時很難判斷是哪一班，補上名冊裡的名稱。
                        className: classNameFor(id || current()),
                        context: `班級資料/雲端同步${error?.mergeBlock ? `｜無法自動合併：${error.mergeBlock}` : ''}`,
                        feature: 'pet',
                        operation: 'cloud_sync',
                        // 目前只能確認雲端與本機快照不同，不能從瀏覽器端
                        // 證明一定是另一台實體裝置。
                        source: error?.source || 'cloud-divergence',
                        notify: error?.notify !== false
                    }
                );
            } catch (e) { /* 通知不能阻擋衝突保護 */ }
            conflicts[recoveryKey(context(id))] = true;
            mergeWaiting.delete(recoveryKey(context(id)));
            mergeBlocks[recoveryKey(context(id))] = error?.mergeBlock || '';
            window.SyncStatusIndicator?.setState('conflict');
            // 比較視窗要重新讀雲端；此時若斷線，只提示等待，不要變成未處理的錯誤
            if (!silent) return showConflict(id).catch(e => {
                if (isOfflineWait(e)) { window.SyncStatusIndicator?.setState('disconnected'); window.NotificationSystem?.warning?.('目前離線，恢復連線後再比較雲端與本機資料'); }
                else window.NotificationSystem?.error?.(e?.message || '無法開啟比較視窗');
            });
            return;
        }

        // 寵物資料與一般班級資料共用同一份安全快照；真正的離線、儲存或
        // 伺服器錯誤仍保留寵物錯誤通知，讓老師知道成果尚未上傳。
        try {
            const rawPet = raw(keyFor('petSettings', id || current()));
            const petConfig = rawPet ? JSON.parse(rawPet) : null;
            if (petConfig?.enabled || petConfig?.coinsEnabled) {
                window.UsageNotify?.petError?.(
                    error?.message || '雲端同步失敗',
                    'cloud_sync',
                    { classId: id || current(), failureStage: error?.code || 'sync_failed' }
                );
            }
        } catch (e) { /* 通知不能阻擋同步錯誤呈現 */ }
        window.SyncStatusIndicator?.setState('error');
        if (!silent) window.NotificationSystem?.error(error.message);
    }
    async function downloadRecovery() {
        try {
            const uid = window.FirebaseConfig?.getCurrentUserId() || 'local';
            // 「找不到共同舊版本」與「雲端是舊版資料」時另存的副本也要拿得到（以前只讀前兩種；v3.74.2）
            const keys = ['', 'auto-merge:', 'no-base:', 'legacy-cloud:'].map(p => `${p}${uid}:${current()}`);
            const copies = await Promise.all(keys.map(k => LocalRecovery.get(k).catch(() => null)));
            const when = x => String(x.exportDate || x.savedAt || '');
            let copy = copies.filter(Boolean).sort((a, b) => when(b).localeCompare(when(a)))[0];
            // 「雲端是舊版資料」那份存的是原始內容：整理成一般備份檔的格式，才能用「匯入備份」還原
            if (copy && !copy.version && copy.values) copy = { version: '1.2', classId: copy.classId, exportDate: copy.savedAt, ...dataFor(copy.values) };
            if (!copy) throw Error('此班目前沒有還原前副本');
            download(copy, '班級成果_還原前副本.json');
        } catch (e) { window.NotificationSystem?.error(e.message); }
    }
    window.CloudSafety = { isOfflineWait, isClientBroken, downloadRecovery, capture, dataFor, fingerprint, read, publish, restore, fastForward, checkpoint, status, showConflict, report, current, download, hasBaseline, hasLocalChangeMarker, markLocalChange, needsUpload, conflictIds, isMergeWaiting };
    // A separate IndexedDB keeps the rollback copy out of localStorage's small quota.
    window.LocalRecovery = {
        async access(mode, key, value) {
            const db = await new Promise((resolve, reject) => { const r = indexedDB.open('ClassManagerRecovery', 1); r.onupgradeneeded = () => r.result.createObjectStore('copies'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(Error('無法保存還原前副本，已停止還原')); });
            try { return await new Promise((resolve, reject) => { const tx = db.transaction('copies', mode), store = tx.objectStore('copies'); const r = mode === 'readwrite' ? store.put(value, key) : store.get(key); tx.oncomplete = () => resolve(r.result); tx.onerror = tx.onabort = () => reject(Error('還原前副本未存妥，已停止還原')); }); } finally { db.close(); }
        },
        put(key, value) { return this.access('readwrite', key, value); },
        get(key) { return this.access('readonly', key); }
    };
})();
