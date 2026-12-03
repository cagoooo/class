/**
 * data-safety-guard.js
 * 🛟 資料保險把關 —— 清除前強制備份，避免悲劇重演
 * @version 3.3.0
 *
 * 背景（真實事故）：
 *   老師頻繁使用班級小管家，瀏覽器累積的網站資料越來越多，跳出「儲存空間已滿」
 *   警告。老師沒多想就用「瀏覽器的清除瀏覽資料」一次清光，結果連 localStorage 裡
 *   的學生互動、加扣分、聯絡簿等紀錄全部消失，且無法復原。
 *
 * ⚠️ 重要前提：
 *   瀏覽器「設定 → 清除瀏覽資料」這個原生動作，網頁【無法攔截】。因此本模組採三層防線：
 *
 *   第 1 層（預防）：儲存空間壓力監測 + 置頂橫幅，在老師「還沒去清」之前就提醒先備份。
 *   第 2 層（把關）：App 內的危險清除按鈕（清除全班、重置分數）一律先過「先備份」閘門。
 *   第 3 層（補救）：配額已滿對話框（class-aware-storage.js）加上「先下載備份」主要按鈕。
 *
 * 備份格式：優先呼叫既有的 DataBackup.export()（與「📥 匯入備份檔案」相容、可還原），
 *           找不到時退而求其次匯出整個 localStorage 完整快照。
 *
 * 對外 API：
 *   window.DataSafetyGuard.guardClear({title, message, dangerLabel}) -> Promise<boolean>
 *   window.DataSafetyGuard.downloadBackup() -> boolean
 *   window.DataSafetyGuard.checkStorage()         手動觸發一次空間檢查
 */
(function () {
    'use strict';

    const LS_LAST_BACKUP = 'dsg_lastBackupAt';
    const LS_SNOOZE = 'dsg_bannerSnoozeUntil';
    const LS_PRESSURE_SNOOZE = 'dsg_pressureSnoozeUntil';
    /**
     * v3.28.2：門檻改看 localStorage，而不是 navigator.storage.estimate() 的總用量。
     * v3.75.8：依瀏覽器實際上限分流——Chrome／Edge／Firefox 的 localStorage 上限是
     * 5,242,880 個 UTF-16 字元（即 localStorageBytes() 算出來的 10 MB），Safari／iOS
     * 則是 5 MB。舊版一律把 3.5 MB 當門檻，導致 Windows Chrome 用到 5.4 MB（僅 54%）
     * 就一直誤報「空間快滿了」。現在兩邊都在約 75% 溫和提醒、92% 才突破略過強提醒。
     */
    const LS_WARN_CHROME_BYTES = 7.5 * 1024 * 1024;
    const LS_CRIT_CHROME_BYTES = 9.2 * 1024 * 1024;
    const LS_WARN_SAFARI_BYTES = 3.8 * 1024 * 1024;
    const LS_CRIT_SAFARI_BYTES = 4.6 * 1024 * 1024;
    const PRESSURE_RATIO = 0.9;                   // 或整個瀏覽器配額已用 ≥ 90%
    const STALE_DAYS = 7;                         // 超過 7 天沒備份就提醒
    const SNOOZE_MS = 24 * 60 * 60 * 1000;        // 「今天不再提醒」snooze 1 天
    const SNOOZE_LONG_MS = 30 * 24 * 60 * 60 * 1000;  // 「30 天內不再提醒」

    function lsThresholds() {
        const ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
        const isSafari = /^((?!chrome|android|crios|fxios|edg).)*safari/i.test(ua);
        return isSafari
            ? { warn: LS_WARN_SAFARI_BYTES, critical: LS_CRIT_SAFARI_BYTES }
            : { warn: LS_WARN_CHROME_BYTES, critical: LS_CRIT_CHROME_BYTES };
    }

    // ───────────────── 工具 ─────────────────
    // 直接讀寫（繞過 class-aware-storage 的班級路由攔截，避免讀到錯班別資料）
    function rawGet(k) {
        try { return (window.ClassAwareStorage && ClassAwareStorage.rawGet) ? ClassAwareStorage.rawGet(k) : localStorage.getItem(k); }
        catch (e) { return null; }
    }
    function rawSet(k, v) {
        try { if (window.ClassAwareStorage && ClassAwareStorage.rawSet) ClassAwareStorage.rawSet(k, v); else localStorage.setItem(k, v); }
        catch (e) { /* 配額滿時寫時間戳可能失敗，可忽略 */ }
    }
    function rawRemove(k) {
        try { if (window.ClassAwareStorage && ClassAwareStorage.rawRemove) ClassAwareStorage.rawRemove(k); else localStorage.removeItem(k); }
        catch (e) { /* ignore */ }
    }
    // 已用 Google 登入且完成過雲端同步時，先前未登入／匿名期間留在本機的 classManager_autoBackup
    // （最高可占 2.4 MB）已經不需要，主動清掉以釋放 localStorage 空間；未登入絕不動它（v3.75.8）。
    function reclaimRedundantAutoBackup() {
        try {
            if (!window.FirebaseConfig?.canWriteCloud?.()) return;
            if (!rawGet('lastSyncTime')) return;
            if (rawGet('classManager_autoBackup') != null) rawRemove('classManager_autoBackup');
        } catch (e) { /* ignore */ }
    }
    function isLoggedInToCloud() {
        try {
            const fc = window.FirebaseConfig;
            if (fc) {
                if (fc.isGoogleUser && fc.isGoogleUser()) return true;            // 記憶體：Google 登入
                if (fc.getCurrentProfile) { const p = fc.getCurrentProfile(); if (p && p.isAnonymous === false) return true; }
            }
            // 後備：持久化登入資料（與右上角顯示同源，登入後即寫入），避免記憶體狀態尚未就緒
            const raw = localStorage.getItem('firebaseUserProfile');
            if (raw) { const pp = JSON.parse(raw); if (pp && pp.isAnonymous === false) return true; }
        } catch (e) { /* ignore */ }
        return false;
    }
    function lastBackupAt() { const v = Number(rawGet(LS_LAST_BACKUP)); return Number.isFinite(v) && v > 0 && v <= Date.now() ? v : 0; }
    function lastCloudSyncAt() {
        const raw = rawGet('lastSyncTime');
        if (!raw) return 0;
        const ts = Date.parse(raw);
        return Number.isFinite(ts) && ts > 0 && ts <= Date.now() + 60000 ? ts : 0;
    }
    // v3.75.9：已登入 Google 且 7 天內有雲端同步成功，就算已有近期備份，不再跳「尚無備份紀錄」藍卡
    function hasRecentCloudBackup() {
        return isLoggedInToCloud() && daysSince(lastCloudSyncAt()) < STALE_DAYS;
    }
    function daysSince(ts) { return ts ? (Date.now() - ts) / 86400000 : Infinity; }
    function fmtBytes(b) {
        if (b == null) return '未知';
        const mb = b / 1048576;
        return mb >= 1 ? mb.toFixed(1) + ' MB' : (b / 1024).toFixed(0) + ' KB';
    }
    function relTime(ts) {
        if (!ts) return '從未';
        const s = (Date.now() - ts) / 1000;
        if (s < 90) return '剛剛';
        if (s < 3600) return Math.round(s / 60) + ' 分鐘前';
        if (s < 86400) return Math.round(s / 3600) + ' 小時前';
        return Math.round(s / 86400) + ' 天前';
    }
    function escapeHtml(s) {
        return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    // 是否真的有值得保護的資料（任一班級的學生名單非空）
    function hasMeaningfulData() {
        try {
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (!k) continue;
                if (/^students(-|$)/.test(k)) {
                    const v = rawGet(k);
                    if (v && v !== '[]' && v.length > 5) return true;
                }
            }
        } catch (e) { /* ignore */ }
        return !!(window.students && window.students.length);
    }
    function localStorageBytes() {
        let n = 0;
        try {
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i); if (!k) continue;
                const v = rawGet(k) || '';
                n += (k.length + v.length) * 2; // UTF-16 約 2 bytes/char
            }
        } catch (e) { /* ignore */ }
        return n;
    }
    function estimateUsage() {
        if (navigator.storage && navigator.storage.estimate) {
            return navigator.storage.estimate()
                .then(r => ({ usage: r.usage || 0, quota: r.quota || 0 }))
                .catch(() => ({ usage: localStorageBytes(), quota: 0 }));
        }
        return Promise.resolve({ usage: localStorageBytes(), quota: 0 });
    }

    // ───────────────── 備份 ─────────────────
    // 注意：DataBackup 是 classnew.html 內聯的 `class DataBackup{}` 宣告，
    //       class 宣告不會掛到 window，但會進入「全域語彙環境」，classic script 之間共用，
    //       因此用裸名（typeof 防呆）取得，而非 window.DataBackup。
    function getDB() {
        try { if (typeof DataBackup !== 'undefined' && DataBackup) return DataBackup; } catch (e) { /* ReferenceError */ }
        return window.DataBackup || null;
    }
    // 掛鉤既有 DataBackup.export，讓任何來源的備份都更新「最近備份時間」
    function hookBackup() {
        const DB = getDB();
        if (DB && DB.export && !DB.__dsgHooked) {
            const orig = DB.export.bind(DB);
            DB.export = function () {
                const r = orig();
                if (r === false) return false;
                rawSet(LS_LAST_BACKUP, String(Date.now()));
                document.querySelector('#dsg-banner.is-stale')?.remove();
                return r;
            };
            DB.__dsgHooked = true;
        }
    }
    function snapshotFallback() {
        try {
            const data = {};
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (!k || k.startsWith('firebase:')) continue; // 略過 Firebase 離線快取（很大且非必要）
                data[k] = rawGet(k);
            }
            const payload = {
                app: '班級小管家', type: 'full-localStorage-snapshot',
                appVersion: window.APP_VERSION || '', exportedAt: new Date().toISOString(), data
            };
            const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = '班級小管家_完整備份_' + (() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); })() + '.json';
            a.click();
            URL.revokeObjectURL(url);
            rawSet(LS_LAST_BACKUP, String(Date.now()));
            if (window.NotificationSystem && NotificationSystem.success) NotificationSystem.success('完整備份已下載');
            return true;
        } catch (e) {
            alert('備份失敗：' + (e && e.message || e));
            return false;
        }
    }
    function downloadBackup() {
        hookBackup();
        const DB = getDB();
        // 備份模組還沒載入完成（備援物件）：改用這裡自己的完整快照下載，不能把「沒匯出」當成功（v3.74.1）
        if (DB && DB.export && !DB.__fallback) {
            try {
                return DB.export() !== false;
            } catch (e) { return snapshotFallback(); }
        }
        return snapshotFallback();
    }
    function getBackupInfo() {
        return { lastBackupAt: lastBackupAt(), cloudLoggedIn: isLoggedInToCloud(), hasData: hasMeaningfulData() };
    }
    function triggerCloudLogin() {
        try {
            if (window.GoogleAuthUI && GoogleAuthUI.login) { GoogleAuthUI.login(); return; }
        } catch (e) { /* ignore */ }
        const btn = document.getElementById('gauth-btn') || document.getElementById('gauth-btn-mobile');
        if (btn) { btn.click(); return; }
        if (window.NotificationSystem && NotificationSystem.info) NotificationSystem.info('請點畫面右上角的「登入」開啟雲端同步');
    }

    // ───────────────── CSS ─────────────────
    function injectCSS() {
        if (document.getElementById('dsg-style')) return;
        const css = `
        .dsg-overlay{position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:100000;display:flex;
            align-items:center;justify-content:center;padding:1rem;animation:dsgFade .2s ease}
        @keyframes dsgFade{from{opacity:0}to{opacity:1}}
        .dsg-box{background:#fff;border-radius:16px;max-width:460px;width:100%;padding:1.6rem;
            box-shadow:0 20px 60px rgba(0,0,0,.35);animation:dsgPop .25s cubic-bezier(.34,1.56,.64,1)}
        @keyframes dsgPop{from{transform:scale(.92);opacity:0}to{transform:scale(1);opacity:1}}
        .dsg-icon{font-size:2.6rem;text-align:center}
        .dsg-title{font-size:1.18rem;font-weight:800;color:#b91c1c;text-align:center;margin:.3rem 0 .5rem}
        .dsg-msg{font-size:.92rem;color:#374151;text-align:center;line-height:1.6;margin-bottom:.8rem}
        .dsg-status{font-size:.8rem;text-align:center;background:#f9fafb;border:1px solid #eef0f2;
            border-radius:10px;padding:.55rem .6rem;margin-bottom:1rem;line-height:1.6}
        .dsg-warn{color:#d97706;font-weight:700}
        .dsg-ok{color:#059669;font-weight:700}
        .dsg-btn{padding:.7rem 1rem;border:none;border-radius:10px;font-weight:700;font-size:.95rem;
            cursor:pointer;transition:transform .1s,box-shadow .15s,background .15s;width:100%}
        .dsg-btn-backup{background:linear-gradient(135deg,#2563eb,#4f46e5);color:#fff;margin-bottom:.55rem}
        .dsg-btn-backup:hover{transform:translateY(-1px);box-shadow:0 6px 16px rgba(79,70,229,.4)}
        .dsg-btn-backup.done{background:linear-gradient(135deg,#059669,#10b981)}
        .dsg-check{display:flex;align-items:center;gap:.5rem;font-size:.85rem;color:#6b7280;
            justify-content:center;margin-bottom:1rem;cursor:pointer}
        .dsg-check input{width:16px;height:16px;cursor:pointer}
        .dsg-row{display:flex;gap:.6rem}
        .dsg-row .dsg-btn{width:50%}
        .dsg-btn-cancel{background:#f3f4f6;color:#374151}
        .dsg-btn-cancel:hover{background:#e5e7eb}
        .dsg-btn-danger{background:#dc2626;color:#fff}
        .dsg-btn-danger:hover:not(:disabled){background:#b91c1c}
        .dsg-btn-danger:disabled{opacity:.45;cursor:not-allowed}

        /* v3.28.2：改成右下角浮動卡片。舊版是插進 students-section 上方，
           出現當下整頁往下推 55px，老師正要按的按鈕就跑掉了（實測回報「出現之後變不能按」）。
           固定定位不影響版面，不會再有位移。 */
        /* bottom 留 5.25rem：右下角已經有「一鍵更新」與同步狀態兩顆浮動鈕（z-index 9998/9999），
           貼齊 1rem 會疊在它們上面擋住點擊。 */
        .dsg-banner{position:fixed;right:1rem;bottom:5.25rem;left:auto;z-index:1200;max-width:min(440px,calc(100vw - 2rem));
            display:flex;flex-wrap:wrap;align-items:center;gap:.75rem;justify-content:space-between;
            border-radius:14px;padding:.9rem 1.1rem;box-shadow:0 10px 30px rgba(0,0,0,.18);
            animation:dsgFade .25s ease}
        @media (max-width:640px){.dsg-banner{left:1rem;right:1rem;max-width:none;bottom:5rem}}
        .dsg-banner.is-pressure{background:linear-gradient(135deg,#fff1f2,#fef3c7);border:2px solid #fca5a5}
        .dsg-banner.is-stale{background:linear-gradient(135deg,#eff6ff,#f0f9ff);border:2px solid #bfdbfe}
        .dsg-bn-text{flex:1 1 260px;font-size:.92rem;font-weight:700;color:#7f1d1d;line-height:1.5}
        .dsg-banner.is-stale .dsg-bn-text{color:#1e40af}
        .dsg-bn-sub{display:block;font-size:.76rem;font-weight:500;color:#6b7280;margin-top:.25rem}
        .dsg-bn-actions{display:flex;flex-wrap:wrap;gap:.5rem}
        .dsg-bn-btn{border:none;border-radius:9999px;padding:.5rem .95rem;font-weight:700;font-size:.82rem;
            cursor:pointer;white-space:nowrap;transition:transform .1s}
        .dsg-bn-btn:active{transform:scale(.95)}
        .dsg-bn-backup{background:linear-gradient(135deg,#dc2626,#ef4444);color:#fff}
        .dsg-bn-cloud{background:#fff;color:#2563eb;border:1px solid #93c5fd}
        .dsg-bn-detail{background:#fff;color:#374151;border:1px solid #d1d5db}
        .dsg-bn-dismiss{background:transparent;color:#6b7280;text-decoration:underline}
        .dsg-bar-track{height:10px;border-radius:999px;background:#e5e7eb;overflow:hidden;margin:.45rem 0 .35rem}
        .dsg-bar-fill{height:100%;border-radius:999px;transition:width .25s ease}
        .dsg-storage-list{list-style:none;margin:.6rem 0 1rem;padding:0;display:flex;flex-direction:column;gap:.4rem;max-height:220px;overflow-y:auto}
        .dsg-storage-row{display:flex;align-items:center;justify-content:space-between;gap:.6rem;font-size:.86rem;
            padding:.45rem .65rem;border-radius:9px;background:#f8fafc;border:1px solid #e2e8f0;color:#1f2937}
        .dsg-storage-row small{color:#64748b;font-weight:500}
        .dsg-storage-row b{white-space:nowrap;font-variant-numeric:tabular-nums}
        .dsg-detail-actions{display:flex;flex-direction:column;gap:.5rem}
        .dsg-btn-clean{background:linear-gradient(135deg,#059669,#10b981);color:#fff}
        .dsg-btn-archive{background:linear-gradient(135deg,#7c3aed,#6366f1);color:#fff}
        .dark .dsg-box{background:#1e293b;color:#f1f5f9;border:1px solid #334155}
        .dark .dsg-msg{color:#cbd5e1}
        .dark .dsg-storage-row{background:#0f172a;border-color:#334155;color:#e2e8f0}
        .dark .dsg-storage-row small{color:#94a3b8}
        .dark .dsg-bar-track{background:#334155}
        .dark .dsg-btn-cancel{background:#334155;color:#e2e8f0}
        `;
        const style = document.createElement('style');
        style.id = 'dsg-style';
        style.textContent = css;
        (document.head || document.documentElement).appendChild(style);
    }

    // ───────────────── 第 2 層：清除前把關閘門 ─────────────────
    function statusLine(info) {
        const b = info.lastBackupAt
            ? '最近備份：<b>' + relTime(info.lastBackupAt) + '</b>'
            : '<span class="dsg-warn">⚠️ 尚未下載過任何備份</span>';
        const c = info.cloudLoggedIn
            ? '<span class="dsg-ok">☁️ 已登入雲端（多一層保障）</span>'
            : '<span class="dsg-warn">☁️ 未登入雲端</span>';
        return b + '　・　' + c;
    }

    function guardClear(opts) {
        opts = opts || {};
        injectCSS();
        return new Promise(resolve => {
            if (document.getElementById('dsg-gate')) { resolve(false); return; }
            const info = getBackupInfo();
            const overlay = document.createElement('div');
            overlay.id = 'dsg-gate';
            overlay.className = 'dsg-overlay';
            overlay.innerHTML = `
                <div class="dsg-box" role="dialog" aria-modal="true">
                    <div class="dsg-icon">🛟</div>
                    <div class="dsg-title">${escapeHtml(opts.title || '清除前，請先備份！')}</div>
                    <div class="dsg-msg">${escapeHtml(opts.message || '此操作會永久刪除資料，且無法復原。')}<br>
                        <b style="color:#b91c1c">曾有老師因此遺失整學期紀錄 —— 請先下載備份再繼續。</b></div>
                    <div class="dsg-status">${statusLine(info)}</div>
                    <button class="dsg-btn dsg-btn-backup" data-act="backup">📥 立即下載備份檔</button>
                    <label class="dsg-check"><input type="checkbox" data-act="ack"> 我確認已經自行備份過了</label>
                    <div class="dsg-row">
                        <button class="dsg-btn dsg-btn-cancel" data-act="cancel">取消</button>
                        <button class="dsg-btn dsg-btn-danger" data-act="confirm" disabled>${escapeHtml(opts.dangerLabel || '確定清除')}</button>
                    </div>
                </div>`;
            document.body.appendChild(overlay);

            const danger = overlay.querySelector('[data-act="confirm"]');
            const ack = overlay.querySelector('[data-act="ack"]');
            const backupBtn = overlay.querySelector('[data-act="backup"]');
            let backedUp = false;
            const refresh = () => { danger.disabled = !(backedUp || ack.checked); };
            const close = (val) => {
                document.removeEventListener('keydown', onEsc);
                overlay.remove();
                resolve(val);
            };
            function onEsc(e) { if (e.key === 'Escape') close(false); }

            backupBtn.addEventListener('click', () => {
                if (downloadBackup()) {
                    backedUp = true;
                    backupBtn.textContent = '✅ 已下載備份，現在可以安全清除';
                    backupBtn.classList.add('done');
                    refresh();
                }
            });
            ack.addEventListener('change', refresh);
            overlay.querySelector('[data-act="cancel"]').addEventListener('click', () => close(false));
            danger.addEventListener('click', () => { if (!danger.disabled) close(true); });
            overlay.addEventListener('click', e => { if (e.target === overlay) close(false); });
            document.addEventListener('keydown', onEsc);
        });
    }

    // ───────────────── 第 1 層：儲存空間壓力 / 備份過期橫幅 ─────────────────
    function bannerHost() {
        const sec = document.getElementById('students-section');
        return (sec && sec.parentElement) || document.body;
    }
    function showBanner(state) {
        if (document.getElementById('dsg-banner')) return;
        injectCSS();
        const bar = document.createElement('div');
        bar.id = 'dsg-banner';
        bar.className = 'dsg-banner ' + (state.pressure ? 'is-pressure' : 'is-stale');
        // 顯示 localStorage 的實際用量（真正會滿的那一個），而不是整個瀏覽器的總用量
        const usageTxt = state.est && state.est.lsBytes ? '（本機資料已用約 ' + fmtBytes(state.est.lsBytes) + '）' : '';
        const loggedIn = isLoggedInToCloud();
        const headline = state.pressure
            ? (loggedIn
                ? '⚠️ 這台電腦的暫存空間快滿了' + usageTxt + '，新紀錄可能存不進去（雲端資料不受影響，建議先下載一份備份或封存舊學期）。'
                : '⚠️ 本機儲存空間快滿了' + usageTxt + '，資料可能存不進去，請先下載備份或登入雲端同步！')
            : !lastBackupAt() ? '📥 目前尚無備份紀錄，建議先下載第一份備份，保護班級資料。'
            : '📅 你已經超過 ' + STALE_DAYS + ' 天沒備份了，建議現在下載一份，以免資料意外消失。';
        const cloudBtn = loggedIn ? '' : '<button class="dsg-bn-btn dsg-bn-cloud" data-act="cloud">☁️ 登入雲端同步</button>';
        const detailBtn = state.pressure ? '<button class="dsg-bn-btn dsg-bn-detail" data-act="detail">📊 查看空間明細</button>' : '';
        bar.innerHTML = `
            <div class="dsg-bn-text">${headline}
                <span class="dsg-bn-sub">提醒：清除瀏覽器的「暫存／Cookie／網站資料」會一併刪掉本機的學生、加扣分與互動紀錄，且無法復原。</span>
            </div>
            <div class="dsg-bn-actions">
                <button class="dsg-bn-btn dsg-bn-backup" data-act="backup">📥 立即下載備份</button>
                ${detailBtn}
                ${cloudBtn}
                <button class="dsg-bn-btn dsg-bn-dismiss" data-act="dismiss">今天不再提醒</button>
                <button class="dsg-bn-btn dsg-bn-dismiss" data-act="dismiss-long" title="30 天內不再顯示這個提醒">30 天內不用提醒我</button>
            </div>`;
        const host = bannerHost();
        host.insertBefore(bar, host.firstChild);

        bar.querySelector('[data-act="backup"]').addEventListener('click', () => {
            if (downloadBackup()) {
                if (state.pressure) rawSet(LS_PRESSURE_SNOOZE, String(Date.now() + SNOOZE_MS));
                bar.querySelector('.dsg-bn-text').innerHTML =
                    '✅ 備份已下載！請把這個檔案存到電腦或雲端硬碟。現在清除暫存就安全了。';
                setTimeout(() => bar.remove(), 5000);
            }
        });
        const detail = bar.querySelector('[data-act="detail"]');
        if (detail) detail.addEventListener('click', openStorageDetailModal);
        const cloud = bar.querySelector('[data-act="cloud"]');
        if (cloud) cloud.addEventListener('click', triggerCloudLogin);
        bar.querySelector('[data-act="dismiss"]').addEventListener('click', () => {
            const until = String(Date.now() + SNOOZE_MS);
            rawSet(LS_SNOOZE, until);
            if (state.pressure) rawSet(LS_PRESSURE_SNOOZE, until);
            bar.remove();
        });
        // 老師反映「一直跳出來、清過了還跳」，點了就要真的安靜（未逼近 92% 寫入崩潰線前不再打擾）
        bar.querySelector('[data-act="dismiss-long"]').addEventListener('click', () => {
            const until = String(Date.now() + SNOOZE_LONG_MS);
            rawSet(LS_SNOOZE, until);
            if (state.pressure) rawSet(LS_PRESSURE_SNOOZE, until);
            bar.remove();
        });
    }

    function checkStorage(force) {
        if (!hasMeaningfulData()) return;
        // 「30 天內不用提醒我」在「很久沒備份」橫幅上只管 stale，不擋往後第一次出現的空間警告；
        // 但老師若在「空間快滿」橫幅上明確按了不再提醒，就記入 LS_PRESSURE_SNOOZE 讓它真的安靜，
        // 只在真正逼近 92% 寫入上限時才突破提醒（v3.75.8）。
        const snoozed = !force && Date.now() < parseInt(rawGet(LS_SNOOZE) || '0', 10);
        const pressureSnoozed = !force && Date.now() < parseInt(rawGet(LS_PRESSURE_SNOOZE) || '0', 10);
        // 安靜挑戰常投影在大螢幕上，麥克風開著時先不跳提醒；每 10 分鐘會再檢查一次
        if (!force && window.QuietChallenge?.isActive?.()) return;
        reclaimRedundantAutoBackup();
        estimateUsage().then(est => {
            const ratio = est.quota ? est.usage / est.quota : 0;
            // localStorage 才是加扣分寫不進去的主因；estimate() 的總用量只當極端情況的第二道
            const lsBytes = localStorageBytes();
            const { warn, critical } = lsThresholds();
            const criticalPressure = lsBytes >= critical || ratio >= PRESSURE_RATIO;
            const pressure = criticalPressure || (!pressureSnoozed && lsBytes >= warn);
            est.lsBytes = lsBytes;
            const stale = !snoozed && daysSince(lastBackupAt()) >= STALE_DAYS && !hasRecentCloudBackup();
            if (pressure || stale) showBanner({ pressure, stale, est });
            else document.getElementById('dsg-banner')?.remove();
        });
    }

    // ───────────────── 本機空間明細與安全暫存清理（v3.75.9） ─────────────────
    const FALLBACK_CLASS_KEYS = ['students', 'groups', 'pointsHistory', 'homeworkList', 'homeworkChecks',
        'notebookEntries', 'lotteryHistory', 'drawnStudentIds', 'classAnnouncements', 'examSubjects',
        'examReminders', 'examAttendance', 'examAbsenceRecords', 'examDayPresets', 'seatingConfig',
        'pointsQuickActions', 'petSettings', 'boardNote', 'boardNoteStyle', 'boardActivity',
        'boardLotteryCfg', 'brushChecked', 'quietChallengeLog'];
    const ALWAYS_SAFE_CACHE_KEYS = new Set(['classManager_lastSync', 'pwaLastUpdateCheck', 'swLastUpdateCheck']);
    const APP_META_EXACT = new Set(['classProfiles', 'currentClassId', 'lastSyncTime', 'lastAutoBackup',
        'pendingSyncKeys', 'theme', 'clockSettings', 'noRepeatLottery', 'timerFullscreenLight',
        'petReduceMotion', 'petViewMode', 'homeworkDashboardView', 'examLightMode', 'examAnalogClock',
        'examSoundsEnabled', 'quietChallengeCfg', 'pomodoroSettings', 'timerBgmSettings', 'autoSyncInterval',
        'gauthLoginReminderDismissed', 'classdb_migrated_v1', 'classAwareStorageMigrated_v1']);
    const APP_META_PREFIXES = ['firebase', 'firestore', 'cloudSafetyBase:', 'cloudSafetyDirty:',
        'workspace', 'dsg_', 'un_', 'pwa', 'sw', 'critical', 'petShare', 'class-manager-', 'classManager_'];

    function analyzeStorage() {
        const classBases = new Set(['students', 'groups', 'pointsHistory',
            ...((window.ClassAwareStorage && window.ClassAwareStorage.SHARED_KEYS) || FALLBACK_CLASS_KEYS)]);
        let profiles = [];
        try { profiles = JSON.parse(rawGet('classProfiles') || '[]'); if (!Array.isArray(profiles)) profiles = []; } catch (e) { profiles = []; }
        const nameMap = new Map([['default', '預設班級']]);
        const knownIds = [];
        profiles.forEach(p => {
            if (!p || p.id == null) return;
            const id = String(p.id);
            nameMap.set(id, String(p.name || (id === 'default' ? '預設班級' : id)));
            if (id !== 'default') knownIds.push(id);
        });
        // 長編號排前面，避免短前綴誤匹配
        knownIds.sort((a, b) => b.length - a.length);

        const canDropAutoBackup = !!(window.FirebaseConfig?.canWriteCloud?.() && rawGet('lastSyncTime'));
        const classBuckets = new Map();
        const cleanableKeys = [];
        let cleanableBytes = 0, appMetaBytes = 0, otherSiteBytes = 0, otherSiteCount = 0, totalBytes = 0;

        function matchClassKey(k) {
            if (classBases.has(k)) return 'default';
            for (const id of knownIds) {
                const suffix = '-' + id;
                if (k.endsWith(suffix) && classBases.has(k.slice(0, -suffix.length))) return id;
            }
            const dash = k.indexOf('-');
            if (dash > 0 && classBases.has(k.slice(0, dash))) return k.slice(dash + 1);
            return null;
        }

        try {
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (!k) continue;
                const v = rawGet(k) || '';
                const bytes = (k.length + v.length) * 2;
                totalBytes += bytes;

                if (ALWAYS_SAFE_CACHE_KEYS.has(k)
                    || (k.startsWith('firebase:') && k.includes('/offline'))
                    || (k === 'classManager_autoBackup' && canDropAutoBackup)) {
                    cleanableKeys.push(k);
                    cleanableBytes += bytes;
                    continue;
                }
                const cid = matchClassKey(k);
                if (cid != null) {
                    const cur = classBuckets.get(cid) || { id: cid, name: nameMap.get(cid) || cid, bytes: 0, keys: 0 };
                    cur.bytes += bytes;
                    cur.keys += 1;
                    classBuckets.set(cid, cur);
                    continue;
                }
                if (APP_META_EXACT.has(k) || APP_META_PREFIXES.some(p => k.startsWith(p))) {
                    appMetaBytes += bytes;
                    continue;
                }
                otherSiteBytes += bytes;
                otherSiteCount += 1;
            }
        } catch (e) { /* ignore */ }

        const classes = [...classBuckets.values()].sort((a, b) => b.bytes - a.bytes);
        const { warn } = lsThresholds();
        const quotaBytes = warn === LS_WARN_SAFARI_BYTES ? 5 * 1024 * 1024 : 10 * 1024 * 1024;
        const percent = Math.min(100, Math.round((totalBytes / quotaBytes) * 100));
        return { totalBytes, quotaBytes, percent, classes, cleanableBytes, cleanableKeys, appMetaBytes, otherSiteBytes, otherSiteCount };
    }

    function cleanSafeCache() {
        const report = analyzeStorage();
        let freedBytes = 0, removedCount = 0;
        report.cleanableKeys.forEach(k => {
            const v = rawGet(k);
            if (v !== null) {
                freedBytes += (k.length + v.length) * 2;
                rawRemove(k);
                removedCount += 1;
            }
        });
        return { freedBytes, removedCount };
    }

    function openStorageDetailModal() {
        injectCSS();
        document.getElementById('dsg-storage-modal')?.remove();
        const r = analyzeStorage();
        const barColor = r.percent >= 85 ? '#dc2626' : r.percent >= 65 ? '#f59e0b' : '#10b981';
        const rows = [];
        r.classes.slice(0, 6).forEach(c => {
            rows.push(`<li class="dsg-storage-row"><span>🏫 ${escapeHtml(c.name)} <small>（班級資料）</small></span><b>${fmtBytes(c.bytes)}</b></li>`);
        });
        if (r.classes.length > 6) {
            const rest = r.classes.slice(6).reduce((s, c) => s + c.bytes, 0);
            rows.push(`<li class="dsg-storage-row"><span>🏫 其餘 ${r.classes.length - 6} 個班級</span><b>${fmtBytes(rest)}</b></li>`);
        }
        if (r.cleanableBytes > 0) {
            rows.push(`<li class="dsg-storage-row"><span>🧹 可安全清理的暫存</span><b>${fmtBytes(r.cleanableBytes)}</b></li>`);
        }
        if (r.appMetaBytes > 0) {
            rows.push(`<li class="dsg-storage-row"><span>⚙️ 系統設定與同步紀錄</span><b>${fmtBytes(r.appMetaBytes)}</b></li>`);
        }
        if (r.otherSiteBytes > 0) {
            rows.push(`<li class="dsg-storage-row"><span>🌐 同網域其他工具 <small>（如剛好學，不動它）</small></span><b>${fmtBytes(r.otherSiteBytes)}</b></li>`);
        }
        if (!rows.length) {
            rows.push('<li class="dsg-storage-row"><span>目前沒有本機資料</span><b>0 KB</b></li>');
        }

        const overlay = document.createElement('div');
        overlay.id = 'dsg-storage-modal';
        overlay.className = 'dsg-overlay';
        const canArchive = !!(window.SemesterArchive && typeof window.SemesterArchive.openUI === 'function');
        overlay.innerHTML = `
            <div class="dsg-box" role="dialog" aria-modal="true" aria-label="本機空間明細">
                <div class="dsg-icon">📊</div>
                <div class="dsg-title" style="color:inherit">本機儲存空間明細</div>
                <div class="dsg-msg" style="margin-bottom:.5rem">
                    已用 <b>${fmtBytes(r.totalBytes)}</b> ／ 上限約 <b>${fmtBytes(r.quotaBytes)}</b>（${r.percent}%）
                    <div class="dsg-bar-track"><div class="dsg-bar-fill" style="width:${r.percent}%;background:${barColor}"></div></div>
                </div>
                <ul class="dsg-storage-list">${rows.join('')}</ul>
                <div class="dsg-detail-actions">
                    ${r.cleanableBytes > 0 ? `<button class="dsg-btn dsg-btn-clean" data-act="clean">🧹 清理安全暫存（釋放約 ${fmtBytes(r.cleanableBytes)}）</button>` : ''}
                    ${canArchive ? '<button class="dsg-btn dsg-btn-archive" data-act="archive">📦 封存舊學期釋放空間</button>' : ''}
                    <button class="dsg-btn dsg-btn-backup" data-act="backup" style="margin-bottom:0">📥 下載本班備份檔</button>
                    <button class="dsg-btn dsg-btn-cancel" data-act="close">關閉</button>
                </div>
            </div>`;
        document.body.appendChild(overlay);

        const close = () => {
            document.removeEventListener('keydown', onEsc);
            overlay.remove();
        };
        function onEsc(e) { if (e.key === 'Escape') close(); }

        const cleanBtn = overlay.querySelector('[data-act="clean"]');
        if (cleanBtn) cleanBtn.addEventListener('click', () => {
            const res = cleanSafeCache();
            if (window.NotificationSystem?.success) NotificationSystem.success(`已清理安全暫存，釋放約 ${fmtBytes(res.freedBytes)}`);
            close();
            openStorageDetailModal();
            checkStorage(false);
        });
        const archBtn = overlay.querySelector('[data-act="archive"]');
        if (archBtn) archBtn.addEventListener('click', () => {
            close();
            try { window.SemesterArchive.openUI(); } catch (e) { /* ignore */ }
        });
        overlay.querySelector('[data-act="backup"]')?.addEventListener('click', () => downloadBackup());
        overlay.querySelector('[data-act="close"]')?.addEventListener('click', close);
        overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
        document.addEventListener('keydown', onEsc);
    }

    function injectBackupHubDetailButton() {
        try {
            const sec = document.getElementById('backup-section');
            if (!sec || document.getElementById('dsg-hub-detail-btn')) return;
            const statusBox = sec.querySelector('#bk-cloud')?.closest('div');
            if (!statusBox) return;
            const btn = document.createElement('button');
            btn.id = 'dsg-hub-detail-btn';
            btn.type = 'button';
            btn.textContent = '📊 查看本機空間明細';
            btn.style.cssText = 'margin-left:auto;padding:2px 10px;border-radius:999px;border:1px solid #10b981;background:#fff;color:#047857;font-size:.78rem;font-weight:700;cursor:pointer;';
            btn.addEventListener('click', openStorageDetailModal);
            statusBox.appendChild(btn);
        } catch (e) { /* ignore */ }
    }

    // ───────────────── 對外 API ─────────────────
    window.DataSafetyGuard = {
        guardClear,
        downloadBackup,
        getBackupInfo,
        analyzeStorage,
        cleanSafeCache,
        openStorageDetailModal,
        checkStorage: () => checkStorage(true),
        checkAuto: () => checkStorage(false)
    };

    // ───────────────── 啟動 ─────────────────
    function boot() {
        injectCSS();
        hookBackup();
        injectBackupHubDetailButton();
        // 載入後稍等，待各模組就緒、學生資料載入完成再檢查
        setTimeout(() => checkStorage(false), 4000);
        // 每 10 分鐘複查一次（老師長時間開著，空間會持續累積）
        setInterval(() => checkStorage(false), 10 * 60 * 1000);
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})();
