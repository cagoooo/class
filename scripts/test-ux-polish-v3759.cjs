'use strict';
// v3.75.9 回歸測試（四項優化）：
// 1. 已登入 Google 且 7 天內有雲端同步成功的老師，不再跳「尚無備份紀錄」藍卡
// 2. 切換班級時若已有下載好等待接手的新版 Service Worker，順手無痛套用再重載
// 3. 本機空間明細分析與安全暫存清理（只清安全暫存、不動班級與同網域其他網站資料、班名跳脫防 XSS）
// 4. 啟動初始化不再為未登入訪客自動建立匿名 Firebase 帳號（徹底根絕匿名覆寫風險與孤兒帳號）

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

let passed = 0;
async function test(name, fn) {
    await fn();
    console.log('PASS', name);
    passed++;
}

function makeFakeDom() {
    const elements = new Map();
    function makeEl(tag) {
        const listeners = {};
        const el = {
            tagName: tag.toUpperCase(),
            id: '',
            className: '',
            _innerHTML: '',
            textContent: '',
            children: [],
            parentElement: null,
            firstChild: null,
            classList: { contains: (c) => el.className.split(/\s+/).includes(c), add() {}, remove() {} },
            addEventListener(ev, fn) { (listeners[ev] ||= []).push(fn); },
            click() { (listeners.click || []).forEach((fn) => fn({ target: el })); },
            insertBefore(child) {
                child.parentElement = el;
                el.children.unshift(child);
                el.firstChild = el.children[0] || null;
                if (child.id) elements.set(child.id, child);
                return child;
            },
            appendChild(child) {
                child.parentElement = el;
                el.children.push(child);
                el.firstChild = el.children[0] || null;
                if (child.id) elements.set(child.id, child);
                return child;
            },
            remove() {
                if (el.id) elements.delete(el.id);
                if (el.parentElement) {
                    const idx = el.parentElement.children.indexOf(el);
                    if (idx >= 0) el.parentElement.children.splice(idx, 1);
                    el.parentElement.firstChild = el.parentElement.children[0] || null;
                }
            },
            querySelector(sel) {
                if (sel === '.dsg-bn-text') return el._textEl;
                const m = /^\[data-act="([^"]+)"\]$/.exec(sel);
                if (m) return el._actButtons[m[1]] || null;
                return null;
            },
            _actButtons: {},
            _textEl: { innerHTML: '' },
            get innerHTML() { return el._innerHTML; },
            set innerHTML(html) {
                el._innerHTML = String(html);
                el._actButtons = {};
                const re = /data-act="([^"]+)"/g;
                let match;
                while ((match = re.exec(el._innerHTML)) !== null) {
                    el._actButtons[match[1]] = makeEl('button');
                }
            },
        };
        return el;
    }

    const head = makeEl('head');
    const body = makeEl('body');
    const document = {
        readyState: 'loading',
        head,
        body,
        documentElement: body,
        addEventListener() {},
        removeEventListener() {},
        createElement: makeEl,
        getElementById: (id) => elements.get(id) || null,
        querySelector: () => null,
    };
    return { document, elements };
}

function createGuardEnv({
    loggedIn = true,
    canWriteCloud = true,
    initialStorage = {},
} = {}) {
    const store = new Map(Object.entries(initialStorage));
    const localStorage = {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => { store.set(k, String(v)); },
        removeItem: (k) => { store.delete(k); },
        key: (i) => [...store.keys()][i] ?? null,
        get length() { return store.size; },
    };
    const { document, elements } = makeFakeDom();
    const ctx = {
        window: null,
        document,
        localStorage,
        navigator: {
            userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
            storage: { estimate: () => Promise.resolve({ usage: 20 * 1024 * 1024, quota: 1000 * 1024 * 1024 }) },
        },
        FirebaseConfig: {
            isGoogleUser: () => loggedIn,
            canWriteCloud: () => loggedIn && canWriteCloud,
            getCurrentProfile: () => (loggedIn ? { uid: 't1', email: 't@smes.tyc.edu.tw', isAnonymous: false } : null),
        },
        ClassAwareStorage: {
            SHARED_KEYS: ['homeworkList', 'notebookEntries', 'seatingConfig'],
            rawGet: (k) => localStorage.getItem(k),
            rawSet: (k, v) => localStorage.setItem(k, v),
            rawRemove: (k) => localStorage.removeItem(k),
        },
        DataBackup: { export: () => true },
        NotificationSystem: { success() {}, info() {}, warning() {} },
        console: { log() {}, warn() {}, error() {} },
        setTimeout: () => 1,
        setInterval: () => 1,
        clearTimeout() {},
        alert() {},
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync('js/data-safety-guard.js', 'utf8'), ctx);
    return { ctx, store, elements };
}

async function flushMicrotasks() {
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
}

(async () => {
    // ─── 1. 已登入且近期同步不再跳「尚無備份紀錄」藍卡 ───
    await test('1a. 已登入 Google 且 3 天內有雲端同步成功，不跳「尚無備份紀錄」藍卡', async () => {
        const threeDaysAgo = new Date(Date.now() - 3 * 86400000).toISOString();
        const { ctx, elements } = createGuardEnv({
            loggedIn: true,
            initialStorage: {
                students: JSON.stringify([{ id: 1, name: '王小明' }]),
                lastSyncTime: threeDaysAgo,
            },
        });
        ctx.DataSafetyGuard.checkAuto();
        await flushMicrotasks();
        assert.equal(elements.get('dsg-banner'), undefined, '已登入且近期雲端同步過不應跳 stale 藍卡');
    });

    await test('1b. 未登入（或超過 7 天未同步）且沒手動備份，仍會跳提醒藍卡', async () => {
        const tenDaysAgo = new Date(Date.now() - 10 * 86400000).toISOString();
        const { ctx: c1, elements: e1 } = createGuardEnv({
            loggedIn: false,
            initialStorage: { students: JSON.stringify([{ id: 1, name: '王小明' }]) },
        });
        c1.DataSafetyGuard.checkAuto();
        await flushMicrotasks();
        assert.ok(e1.get('dsg-banner'), '未登入且沒備份應提醒');

        const { ctx: c2, elements: e2 } = createGuardEnv({
            loggedIn: true,
            initialStorage: {
                students: JSON.stringify([{ id: 1, name: '王小明' }]),
                lastSyncTime: tenDaysAgo,
            },
        });
        c2.DataSafetyGuard.checkAuto();
        await flushMicrotasks();
        assert.ok(e2.get('dsg-banner'), '超過 7 天沒同步也沒手動備份仍應提醒');
    });

    // ─── 2. 切換班級順手無痛套用等待中的新版本 ───
    await test('2. PWAInstaller.activateWaitingIfReady() 有 waiting SW 才送 SKIP_WAITING，且 class-profiles 換班會呼叫', () => {
        const posted = [];
        const ctx = {
            window: null,
            document: { readyState: 'loading', addEventListener() {}, getElementById: () => null },
            navigator: { userAgent: 'Chrome', serviceWorker: {} },
            localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
            sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
            location: { reload() {} },
            console: { log() {}, warn() {}, error() {} },
            setTimeout: () => 1,
            clearTimeout() {},
            addEventListener() {},
        };
        ctx.window = ctx;
        vm.createContext(ctx);
        vm.runInContext(fs.readFileSync('js/pwa-install.js', 'utf8'), ctx);
        assert.equal(typeof ctx.PWAInstaller.activateWaitingIfReady, 'function', '應匯出 activateWaitingIfReady');

        // 沒有 waiting SW → 回傳 false
        assert.equal(ctx.PWAInstaller.activateWaitingIfReady(), false);

        // 有 waiting SW → 送出 SKIP_WAITING 並回傳 true
        ctx.__pwaUpdateRegistration = { waiting: { postMessage: (m) => posted.push(m) } };
        assert.equal(ctx.PWAInstaller.activateWaitingIfReady(), true);
        assert.equal(JSON.stringify(posted), JSON.stringify([{ type: 'SKIP_WAITING' }]));

        // 原始碼守門：class-profiles.js switchTo() 重載前有呼叫 activateWaitingIfReady
        const cp = fs.readFileSync('js/class-profiles.js', 'utf8');
        assert.match(cp, /PWAInstaller\?\.activateWaitingIfReady\?\.\(\)/, '切換班級重載前應先嘗試套用等待中新版');
    });

    // ─── 3. 本機空間明細分析、安全暫存清理與 XSS 跳脫 ───
    await test('3a. analyzeStorage 正確分類各班資料、安全暫存、系統設定與同網域其他網站，cleanSafeCache 絕不誤刪其他資料', () => {
        const { ctx, store } = createGuardEnv({
            loggedIn: true,
            canWriteCloud: true,
            initialStorage: {
                classProfiles: JSON.stringify([
                    { id: 'default', name: '601<script>alert(1)</script>' },
                    { id: 'c2', name: '602班' },
                ]),
                students: JSON.stringify([{ id: 1, name: '甲' }]),
                pointsHistory: 'a'.repeat(50000),
                'students-c2': JSON.stringify([{ id: 2, name: '乙' }]),
                'pointsHistory-c2': 'b'.repeat(20000),
                classManager_autoBackup: 'c'.repeat(40000),
                pwaLastUpdateCheck: '123456',
                lastSyncTime: new Date().toISOString(),
                akailao_some_other_app_key: 'z'.repeat(30000),
            },
        });
        assert.equal(typeof ctx.DataSafetyGuard.analyzeStorage, 'function', '應匯出 analyzeStorage');
        const report = ctx.DataSafetyGuard.analyzeStorage();
        assert.equal(report.classes.length, 2);
        assert.equal(report.classes[0].id, 'default', '應依大小由大到小排序');
        assert.equal(report.classes[1].id, 'c2');
        assert.ok(report.cleanableBytes >= 80000, '已登入同步應將殘留 autoBackup 與節流時間戳納入可清理暫存');
        assert.ok(report.otherSiteBytes >= 60000, '同網域其他網站鍵應分開計入 otherSiteBytes');
        assert.equal(report.otherSiteCount, 1);

        // 執行一鍵清理安全暫存
        const cleaned = ctx.DataSafetyGuard.cleanSafeCache();
        assert.ok(cleaned.freedBytes >= 80000);
        assert.equal(store.has('classManager_autoBackup'), false, '安全暫存應被清除');
        assert.equal(store.has('pwaLastUpdateCheck'), false, '節流時間戳應被清除');
        assert.equal(store.has('pointsHistory'), true, '班級資料絕不可被清除');
        assert.equal(store.has('pointsHistory-c2'), true, '其他班級資料絕不可被清除');
        assert.equal(store.has('akailao_some_other_app_key'), true, '同網域其他網站（如剛好學）資料絕不可被清除');

        // 打開空間明細視窗並確認 XSS 跳脫
        ctx.DataSafetyGuard.openStorageDetailModal();
        const modal = ctx.document.getElementById('dsg-storage-modal');
        assert.ok(modal, '應開啟空間明細視窗');
        assert.doesNotMatch(modal.innerHTML, /<script>alert\(1\)<\/script>/, '班級名稱必須跳脫 HTML');
        assert.match(modal.innerHTML, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    });

    await test('3b. 空間快滿卡片上包含「查看空間明細」按鈕', async () => {
        const big8MB = 'x'.repeat(Math.floor(4.0 * 1024 * 1024));
        const { ctx, elements } = createGuardEnv({
            loggedIn: true,
            initialStorage: {
                students: JSON.stringify([{ id: 1, name: '甲' }]),
                pointsHistory: big8MB,
                dsg_lastBackupAt: String(Date.now()),
            },
        });
        ctx.DataSafetyGuard.checkStorage();
        await flushMicrotasks();
        const banner = elements.get('dsg-banner');
        assert.ok(banner);
        assert.ok(banner.querySelector('[data-act="detail"]'), '空間提醒卡片應有「查看空間明細」按鈕');
    });

    // ─── 4. 啟動初始化不再為未登入訪客自動建立匿名帳號 ───
    await test('4. firebase-sync.js 啟動初始化只等認證還原，未登入訪客不呼叫 signIn()／signInAnonymously()', async () => {
        let anonSignInCalls = 0;
        let statusHtml = '';
        const makeSyncCtx = (restoredUser) => {
            anonSignInCalls = 0;
            statusHtml = '';
            const c = {
                window: null,
                localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
                document: {
                    readyState: 'loading',
                    addEventListener() {},
                    getElementById: (id) => (id === 'cloud-status' ? { set innerHTML(v) { statusHtml = v; } } : null),
                },
                console: { log() {}, warn() {}, error() {} },
                setTimeout: () => 1,
                clearTimeout() {},
                FirebaseConfig: {
                    initialize: async () => true,
                    waitForAuthReady: async () => restoredUser,
                    signIn: async () => { anonSignInCalls++; return 'anon-should-not-happen'; },
                },
            };
            c.window = c;
            vm.createContext(c);
            vm.runInContext(fs.readFileSync('js/firebase-sync.js', 'utf8'), c);
            return c;
        };

        // 4a. 未登入訪客：不建立匿名帳號，狀態為離線
        const guest = makeSyncCtx(null);
        assert.equal(await guest.FirebaseSync.init(), true);
        assert.equal(anonSignInCalls, 0, '未登入訪客啟動時不應呼叫匿名登入 signIn()');
        assert.match(statusHtml, /離線/, '未登入訪客狀態應顯示離線而非已連線');

        // 4b. 已登入 Google 老師：同樣不呼叫匿名登入，狀態顯示已連線
        const teacher = makeSyncCtx({ uid: 't1', isAnonymous: false, email: 't@smes.tyc.edu.tw' });
        assert.equal(await teacher.FirebaseSync.init(), true);
        assert.equal(anonSignInCalls, 0);
        assert.match(statusHtml, /已連線/, '已登入 Google 老師應顯示已連線');
    });

    console.log(`✅ v3.75.9 四項優化回歸測試通過：${passed} 項`);
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
