'use strict';
// v3.75.8 回歸測試：本機儲存空間提醒不該在 Chrome 5.4 MB 就誤報、不該讓「不再提醒」失效、
// 不該對已登入老師還喊「登入雲端同步」，且已登入同步後可清掉匿名期間殘留的 classManager_autoBackup。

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
            classList: { contains: (c) => el.className.split(/\s+/).includes(c) },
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
        querySelector: (sel) => {
            if (sel === '#dsg-banner.is-stale') {
                const b = elements.get('dsg-banner');
                return b && b.className.includes('is-stale') ? b : null;
            }
            return null;
        },
    };
    return { document, elements };
}

function createGuardEnv({
    userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    loggedIn = true,
    canWriteCloud = true,
    initialStorage = {},
    estimate = { usage: 20 * 1024 * 1024, quota: 1000 * 1024 * 1024 },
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
            userAgent,
            storage: { estimate: () => Promise.resolve(estimate) },
        },
        FirebaseConfig: {
            isGoogleUser: () => loggedIn,
            canWriteCloud: () => loggedIn && canWriteCloud,
            getCurrentProfile: () => (loggedIn ? { uid: 't1', email: 't@smes.tyc.edu.tw', isAnonymous: false } : { uid: 'a1', isAnonymous: true }),
        },
        ClassAwareStorage: {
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
    await test('Windows Chrome 本機資料 5.4 MB（上限 10 MB，僅 54%）不應誤報「儲存空間快滿了」', async () => {
        // 2.7M 字元 × 2 bytes = 5.4 MB UTF-16（與老師截圖完全相同）
        const bigPayload = 'x'.repeat(Math.floor(2.7 * 1024 * 1024));
        const { ctx, elements } = createGuardEnv({
            loggedIn: true,
            initialStorage: {
                students: JSON.stringify([{ id: 1, name: '王小明' }]),
                pointsHistory: bigPayload,
                dsg_lastBackupAt: String(Date.now()),
            },
        });
        ctx.DataSafetyGuard.checkStorage();
        await flushMicrotasks();
        assert.equal(elements.get('dsg-banner'), undefined, 'Chrome 5.4 MB 不應跳出空間快滿橫幅');
    });

    await test('Safari 本機資料 4.0 MB（上限 5 MB，達 80%）仍應正確跳出提醒', async () => {
        const safariPayload = '測'.repeat(Math.floor(2.0 * 1024 * 1024)); // 4.0 MB UTF-16
        const { ctx, elements } = createGuardEnv({
            userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
            loggedIn: false,
            initialStorage: {
                students: JSON.stringify([{ id: 1, name: '王小明' }]),
                pointsHistory: safariPayload,
                dsg_lastBackupAt: String(Date.now()),
            },
        });
        ctx.DataSafetyGuard.checkStorage();
        await flushMicrotasks();
        const banner = elements.get('dsg-banner');
        assert.ok(banner, 'Safari 4.0 MB 應跳出空間快滿提醒');
        assert.match(banner.innerHTML, /登入雲端同步/, '未登入時文案應提示登入雲端同步');
    });

    await test('已登入 Google 老師達到提醒門檻（Chrome 8.0 MB）時，文案不再叫他「登入雲端同步」，且按「今天不再提醒」或「30 天內不用提醒我」真的會安靜', async () => {
        const big8MB = 'x'.repeat(Math.floor(4.0 * 1024 * 1024)); // 8.0 MB UTF-16
        const { ctx, elements } = createGuardEnv({
            loggedIn: true,
            initialStorage: {
                students: JSON.stringify([{ id: 1, name: '王小明' }]),
                pointsHistory: big8MB,
                dsg_lastBackupAt: String(Date.now()),
            },
        });
        ctx.DataSafetyGuard.checkStorage();
        await flushMicrotasks();
        const banner = elements.get('dsg-banner');
        assert.ok(banner, 'Chrome 8.0 MB 應跳出提醒');
        assert.doesNotMatch(banner.innerHTML, /或登入雲端同步/, '已登入老師不應再看到「或登入雲端同步」');
        assert.match(banner.innerHTML, /雲端資料不受影響/, '應安撫老師雲端資料不受影響');

        // 點「30 天內不用提醒我」
        banner.querySelector('[data-act="dismiss-long"]').click();
        assert.equal(elements.get('dsg-banner'), undefined, '點擊後應立即關閉橫幅');

        // 模擬 10 分鐘後定期自動檢查（非 force）→ 不可立刻又跳回來！
        ctx.DataSafetyGuard.checkAuto();
        await flushMicrotasks();
        assert.equal(elements.get('dsg-banner'), undefined, '按下 30 天內不再提醒後，定期檢查不可 10 分鐘後又跳出來');
    });

    await test('即使在空間提醒按了不再提醒，真正逼近上限（Chrome 9.4 MB）時仍要突破提醒避免寫入失敗', async () => {
        const huge94MB = 'x'.repeat(Math.floor(4.7 * 1024 * 1024)); // 9.4 MB UTF-16
        const { ctx, elements } = createGuardEnv({
            loggedIn: true,
            initialStorage: {
                students: JSON.stringify([{ id: 1, name: '王小明' }]),
                pointsHistory: huge94MB,
                dsg_lastBackupAt: String(Date.now()),
                dsg_pressureSnoozeUntil: String(Date.now() + 10 * 86400000),
            },
        });
        ctx.DataSafetyGuard.checkAuto();
        await flushMicrotasks();
        assert.ok(elements.get('dsg-banner'), '逼近 92% 寫入崩潰線時仍應突破提醒');
    });

    await test('已登入且完成過雲端同步時，會自動清掉先前匿名期間殘留的 classManager_autoBackup 釋放空間', async () => {
        const autoBackup3MB = 'b'.repeat(Math.floor(1.5 * 1024 * 1024)); // 3.0 MB UTF-16
        const data5MB = 'x'.repeat(Math.floor(2.5 * 1024 * 1024));       // 5.0 MB UTF-16 -> 合計 8.0 MB
        const { ctx, store, elements } = createGuardEnv({
            loggedIn: true,
            canWriteCloud: true,
            initialStorage: {
                students: JSON.stringify([{ id: 1, name: '王小明' }]),
                pointsHistory: data5MB,
                classManager_autoBackup: autoBackup3MB,
                lastSyncTime: new Date().toISOString(),
                dsg_lastBackupAt: String(Date.now()),
            },
        });
        ctx.DataSafetyGuard.checkAuto();
        await flushMicrotasks();
        assert.equal(store.has('classManager_autoBackup'), false, '已登入且同步過應清掉殘留的 classManager_autoBackup');
        assert.equal(elements.get('dsg-banner'), undefined, '釋放後剩 5.0 MB，不需再跳空間快滿警告');
    });

    await test('未登入老師絕不會自動刪掉 classManager_autoBackup', async () => {
        const autoBackup2MB = 'b'.repeat(Math.floor(1.0 * 1024 * 1024));
        const { ctx, store } = createGuardEnv({
            loggedIn: false,
            canWriteCloud: false,
            initialStorage: {
                students: JSON.stringify([{ id: 1, name: '王小明' }]),
                classManager_autoBackup: autoBackup2MB,
                lastSyncTime: new Date().toISOString(),
                dsg_lastBackupAt: String(Date.now()),
            },
        });
        ctx.DataSafetyGuard.checkAuto();
        await flushMicrotasks();
        assert.equal(store.has('classManager_autoBackup'), true, '未登入不可刪除本機自動備份');
    });

    console.log(`✅ 本機儲存空間提醒回歸測試通過：${passed} 項`);
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
