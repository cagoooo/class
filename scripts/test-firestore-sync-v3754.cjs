'use strict';
// v3.75.4 回歸測試：
// 1. 停用 Firestore 9.22.0 多分頁 IndexedDB 持久化（班級小管家離線資料存在 localStorage／專屬 IDB，不靠 Firestore 快取）
// 2. CloudSafety.read 與 SemesterArchive 改用單次 parts 集合查詢，不再並發開 N 個單文件監聽目標
// 3. CloudSafety.report 辨識 Firestore SDK 內部斷言，不誤報寵物系統失敗並通知 AutoSync 停止無效重試

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

let passed = 0;
async function test(name, fn) {
    await fn();
    console.log('PASS', name);
    passed++;
}

class TrackingFakeDb {
    constructor() {
        this.data = new Map();
        this.getCalls = [];
        this.tail = Promise.resolve();
    }
    ref(path) {
        const db = this;
        const isCollection = path.split('/').length % 2 === 1;
        const r = {
            path,
            id: path.split('/').at(-1),
            doc: k => {
                if (!isCollection) throw Error('DocumentReference has no doc method');
                return db.ref(path + '/' + k);
            },
            collection: k => db.ref(path + '/' + k),
            set: async (d, o) => {
                db.data.set(path, o && o.merge ? { ...(db.data.get(path) || {}), ...structuredClone(d) } : structuredClone(d));
            },
            delete: async () => { db.data.delete(path); },
            get: async (opts) => {
                db.getCalls.push({ path, isCollection, source: opts?.source });
                if (isCollection) {
                    // 模擬 Firestore 真正回傳順序：依文件編號字典序（'0','1','10','11',...,'2','20'）
                    const docs = [...db.data]
                        .filter(([p]) => p.startsWith(path + '/') && p.split('/').length === path.split('/').length + 1)
                        .sort(([a], [b]) => a.localeCompare(b))
                        .map(([p, d]) => ({ id: p.split('/').at(-1), exists: true, data: () => structuredClone(d) }));
                    return { docs, empty: !docs.length, size: docs.length, forEach: f => docs.forEach(f) };
                }
                const value = db.data.get(path);
                return { id: path.split('/').at(-1), exists: value !== undefined, data: () => structuredClone(value) };
            },
        };
        return r;
    }
    collection(path) { return this.ref(path); }
    batch() {
        const ops = [];
        return {
            set: (r, d) => ops.push([r.path, d]),
            commit: async () => { for (const [p, d] of ops) this.data.set(p, structuredClone(d)); },
        };
    }
    async runTransaction(fn) {
        const prev = this.tail;
        let unlock;
        this.tail = new Promise(r => unlock = r);
        await prev;
        try {
            const ops = [];
            const res = await fn({ get: r => r.get(), set: (r, d) => ops.push([r.path, d]) });
            for (const [p, d] of ops) this.data.set(p, structuredClone(d));
            return res;
        } finally { unlock(); }
    }
}

function setupCloud(db = new TrackingFakeDb(), { withAssertionHelper = true } = {}) {
    class Storage {
        constructor() { this.data = new Map(); }
        getItem(k) { return this.data.get(k) ?? null; }
        setItem(k, v) { this.data.set(k, String(v)); }
        removeItem(k) { this.data.delete(k); }
        key(i) { return [...this.data.keys()][i] ?? null; }
        get length() { return this.data.size; }
    }
    const storage = new Storage();
    storage.setItem('currentClassId', 'default');
    const notices = { error: [], warning: [], success: [] };
    const petErrors = [];
    const syncStates = [];
    const fc = {
        getCurrentUserId: () => 'teacher',
        getDb: () => db,
        isConnected: () => true,
        isGoogleUser: () => true,
        canWriteCloud: () => true,
        isClientTerminated: e => /The client has already been terminated/i.test(String(e?.message || '')),
    };
    if (withAssertionHelper) {
        fc.isFirestoreAssertion = e => /FIRESTORE\s*\(\d+\.\d+\.\d+\)\s*INTERNAL ASSERTION FAILED:\s*Unexpected state/i.test(String(e?.message || ''));
    }
    const c = {
        Storage,
        localStorage: storage,
        sessionStorage: new Storage(),
        crypto: webcrypto,
        navigator: { onLine: true },
        console: { log() {}, warn() {}, error() {} },
        document: { readyState: 'loading', addEventListener() {}, getElementById: () => null },
        addEventListener() {},
        alert() {},
        setTimeout() {},
        clearTimeout() {},
        NotificationSystem: {
            error: m => notices.error.push(m),
            warning: m => notices.warning.push(m),
            success: m => notices.success.push(m),
        },
        UsageNotify: { petError: (...args) => petErrors.push(args), syncConflict() {} },
        FirebaseConfig: fc,
        SyncStatusIndicator: { updateStateBasedOnSync() {}, setState: s => syncStates.push(s) },
        firebase: { firestore: { FieldValue: { serverTimestamp: () => 1 } } },
        ClassPets: {
            prepare() {}, render() {},
            xpFor: () => 0, coinsFor: () => 0,
        },
    };
    c.window = c;
    vm.createContext(c);
    for (const f of ['class-aware-storage', 'backup-integrity', 'cloud-merge', 'cloud-safety', 'data-backup', 'semester-archive']) {
        vm.runInContext(fs.readFileSync('js/' + f + '.js', 'utf8'), c);
    }
    const recovery = new Map();
    c.LocalRecovery = { put: async (k, v) => recovery.set(k, structuredClone(v)), get: async k => recovery.get(k) };
    c.students = [{ id: 1, name: '測試學生', points: 5 }];
    c.groups = [];
    c.pointsHistory = [];
    storage.setItem('students', JSON.stringify(c.students));
    storage.setItem('groups', '[]');
    storage.setItem('pointsHistory', '[]');
    storage.setItem('petSettings', JSON.stringify({ enabled: true, coinsEnabled: true, rules: [], products: [] }));
    return { c, db, storage, notices, petErrors, syncStates };
}

(async () => {
    await test('FirebaseConfig 初始化不再呼叫 enablePersistence（避免 9.22.0 多分頁 IndexedDB 快取斷言與漏段）', async () => {
        let persistenceCalls = 0;
        const firebase = {
            apps: [],
            initializeApp: () => ({}),
            app: () => ({}),
            auth: () => ({ onAuthStateChanged() {}, currentUser: null }),
            firestore: () => ({ enablePersistence: async () => { persistenceCalls++; } }),
        };
        const ctx = {
            window: null,
            firebase,
            console: { log() {}, warn() {}, error() {} },
            location: { hostname: 'localhost' },
            localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
            document: { querySelector: () => null },
            navigator: { onLine: true },
            setTimeout,
            clearTimeout,
            addEventListener() {},
        };
        ctx.window = ctx;
        ctx.self = ctx;
        vm.createContext(ctx);
        vm.runInContext(fs.readFileSync('js/firebase-config.js', 'utf8'), ctx);
        const ok = await ctx.FirebaseConfig.initialize();
        assert.equal(ok, true);
        assert.equal(persistenceCalls, 0, '不應再啟用 Firestore IndexedDB 離線持久化');
        assert.equal(typeof ctx.FirebaseConfig.isFirestoreAssertion, 'function', '應匯出 isFirestoreAssertion');
        assert.equal(ctx.FirebaseConfig.isFirestoreAssertion(new Error('FIRESTORE (9.22.0) INTERNAL ASSERTION FAILED: Unexpected state')), true);
        assert.equal(ctx.FirebaseConfig.isFirestoreAssertion(new Error('network error')), false);
    });

    await test('CloudSafety.read 讀取 21 段快照時只做 1 次 parts 集合查詢，且能正確還原字典序回傳的分段', async () => {
        const a = setupCloud();
        // 製造超過 20 段（~1.24 MB，與實務老師 21 段規模相同）的班級資料
        a.c.pointsHistory = Array.from({ length: 3500 }, (_, i) => ({
            id: 'rec-' + i,
            studentId: 1,
            points: 1,
            reason: '上課表現優良與積極參與討論活動紀錄內容加長確認跨越多個六十千位元組分段'.repeat(8),
        }));
        a.storage.setItem('pointsHistory', JSON.stringify(a.c.pointsHistory));
        await a.c.CloudSafety.publish('default');

        const head = a.db.data.get('users/teacher/appSettings/syncRevision');
        assert.ok(head.count >= 21, '應至少分成 21 段，實際：' + head.count);

        // 另一台裝置（沒有 readCache）讀取
        const b = setupCloud(a.db);
        a.db.getCalls.length = 0;
        const remote = await b.c.CloudSafety.read('default');
        const restored = b.c.CloudSafety.dataFor(remote.values);
        assert.equal(restored.pointsHistory.length, 3500);
        assert.equal(restored.pointsHistory[0].id, 'rec-0');
        assert.equal(restored.pointsHistory[3499].id, 'rec-3499');

        const partCollectionGets = a.db.getCalls.filter(x => x.isCollection && x.path.endsWith('/parts') && x.source === 'server');
        const singlePartDocGets = a.db.getCalls.filter(x => !x.isCollection && /\/parts\/\d+$/.test(x.path));
        assert.equal(partCollectionGets.length, 1, '應只做 1 次 parts 集合 server 查詢');
        assert.equal(singlePartDocGets.length, 0, '不應逐段發送 21 個單文件查詢');
    });

    await test('CloudSafety.read 面對缺段、多段、編號不符或非字串內容仍一律拒絕還原', async () => {
        const makeEnv = async () => {
            const a = setupCloud();
            a.storage.setItem('boardNote', '測試文字'.repeat(25000)); // 多段
            await a.c.CloudSafety.publish('default');
            const token = a.db.data.get('users/teacher/appSettings/syncRevision').token;
            const prefix = `users/teacher/syncSnapshots/${token}/parts/`;
            return { a, prefix };
        };

        // 缺段
        {
            const { a, prefix } = await makeEnv();
            a.db.data.delete(prefix + '1');
            const b = setupCloud(a.db);
            await assert.rejects(b.c.CloudSafety.read('default'), /分段不完整/);
        }
        // 多餘雜訊文件
        {
            const { a, prefix } = await makeEnv();
            a.db.data.set(prefix + '99', { index: 99, text: 'junk' });
            const b = setupCloud(a.db);
            await assert.rejects(b.c.CloudSafety.read('default'), /分段不完整/);
        }
        // 文件 ID 與 index 欄位不符
        {
            const { a, prefix } = await makeEnv();
            const p0 = a.db.data.get(prefix + '0');
            a.db.data.set(prefix + '0', { ...p0, index: 1 });
            const b = setupCloud(a.db);
            await assert.rejects(b.c.CloudSafety.read('default'), /分段不完整/);
        }
        // text 非字串
        {
            const { a, prefix } = await makeEnv();
            a.db.data.set(prefix + '0', { index: 0, text: 12345 });
            const b = setupCloud(a.db);
            await assert.rejects(b.c.CloudSafety.read('default'), /分段不完整/);
        }
    });

    await test('SemesterArchive 讀取多段封存時也改用 1 次 parts 集合查詢，缺段仍會阻擋', async () => {
        const a = setupCloud();
        a.storage.setItem('boardNote', '封存測試內容'.repeat(25000));
        await a.c.CloudSafety.publish('default');
        await a.c.SemesterArchive.archiveSemester('2026-S1', {});

        const head = a.db.data.get('users/teacher/archives/2026-S1');
        assert.ok(head.count >= 3, '封存應至少 3 段，實際：' + head.count);

        a.db.getCalls.length = 0;
        let exported = null;
        a.c.DataBackup.exportJSON = d => { exported = d; };
        await a.c.SemesterArchive.downloadArchive('2026-S1');
        assert.ok(exported && exported.boardNote.length === 6 * 25000);
        const colGets = a.db.getCalls.filter(x => x.isCollection && x.path.endsWith('/archives/2026-S1/parts') && x.source === 'server');
        const docGets = a.db.getCalls.filter(x => !x.isCollection && /\/archives\/2026-S1\/parts\/\d+$/.test(x.path));
        assert.equal(colGets.length, 1, '封存應只做 1 次 parts 集合查詢');
        assert.equal(docGets.length, 0, '封存不應逐段發送單文件查詢');

        a.db.data.delete('users/teacher/archives/2026-S1/parts/1');
        await assert.rejects(a.c.SemesterArchive.downloadArchive('2026-S1'), /封存分段不完整/);
    });

    await test('CloudSafety.report 遇到 Firestore SDK 內部斷言不誤報寵物錯誤，並標記連線需重整（含舊版 FirebaseConfig 相容）', async () => {
        for (const withHelper of [true, false]) {
            const env = setupCloud(new TrackingFakeDb(), { withAssertionHelper: withHelper });
            assert.equal(env.c.CloudSafety.isClientBroken(), false);
            const err = new Error('FIRESTORE (9.22.0) INTERNAL ASSERTION FAILED: Unexpected state');
            await env.c.CloudSafety.report(err, 'default', false);
            assert.equal(env.petErrors.length, 0, '不應誤報為寵物系統操作失敗');
            assert.equal(env.syncStates.at(-1), 'disconnected');
            assert.ok(env.notices.warning.some(m => m.includes('重新整理')), '非靜默時應提醒老師重新整理');
            assert.equal(env.c.CloudSafety.isClientBroken(), true, '應標記 Firestore 用戶端已中斷');
        }
        // 一般非預期錯誤仍照常通報
        const env2 = setupCloud();
        await env2.c.CloudSafety.report(new Error('未知資料庫權限錯誤'), 'default', true);
        assert.equal(env2.petErrors.length, 1);
        assert.equal(env2.c.CloudSafety.isClientBroken(), false);
    });

    await test('Firestore 用戶端中斷後，AutoSync 不再排程無效重試', async () => {
        const scheduled = [];
        const ctx = {
            window: null,
            console: { log() {}, warn() {}, error() {} },
            navigator: { onLine: true },
            document: {
                readyState: 'complete',
                visibilityState: 'visible',
                addEventListener() {},
                removeEventListener() {},
                getElementById: () => ({ classList: { add() {}, remove() {} }, style: {} }),
                createElement: () => ({ id: '', title: '', style: {}, textContent: '', classList: { add() {}, remove() {} } }),
                body: { appendChild() {} },
                head: { appendChild() {} },
            },
            localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
            requestAnimationFrame: cb => cb(),
            setInterval: () => 1,
            clearInterval() {},
            setTimeout: (fn, ms) => { scheduled.push(ms); return scheduled.length; },
            clearTimeout() {},
            FirebaseConfig: { canWriteCloud: () => true },
            CloudSafety: {
                hasLocalChangeMarker: () => true,
                status: () => 'pending',
                isClientBroken: () => true,
            },
            FirebaseSync: { syncPendingClasses: async () => false },
            syncStatus: { isSyncing: false },
        };
        ctx.window = ctx;
        vm.createContext(ctx);
        vm.runInContext(fs.readFileSync('js/auto-sync.js', 'utf8'), ctx);
        ctx.AutoSync.start();
        scheduled.length = 0;
        const ok = await ctx.AutoSync.triggerNow();
        assert.equal(ok, false);
        assert.equal(scheduled.length, 0, 'Firestore 用戶端已失效時不應排程 5 秒重試');
    });

    console.log(passed + ' firestore-sync v3.75.4 checks passed');
})().catch(e => {
    console.error(e);
    process.exit(1);
});
