'use strict';
// v3.75.7 回歸測試：
// 啟動時 Firebase Auth 還在從 IndexedDB 非同步還原已登入的 Google 老師帳號（currentUser 暫時為 null）。
// FirebaseConfig.signIn()（匿名登入備援）必須等初次認證還原完成後再決定；
// 若已還原為 Google（或既有匿名）帳號，絕不可呼叫 firebaseAuth.signInAnonymously()，
// 否則 Firebase Auth 9.22.0 會新建匿名帳號並覆寫 IndexedDB，導致老師每次重載／切班級都被強制登出。

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

let passed = 0;
async function test(name, fn) {
    await fn();
    console.log('PASS', name);
    passed++;
}

function createFakeAuth({ restoredUser = null, hydrateDelayMs = 25 } = {}) {
    const listeners = [];
    let hydrated = false;
    let anonCalls = 0;
    let resolveHydrate;
    const initPromise = new Promise((r) => { resolveHydrate = r; });

    const notify = (u) => {
        for (const cb of [...listeners]) cb(u);
    };

    const auth = {
        currentUser: null,
        get anonCalls() { return anonCalls; },
        onAuthStateChanged(cb) {
            listeners.push(cb);
            if (hydrated) {
                queueMicrotask(() => cb(auth.currentUser));
            }
            return () => {
                const idx = listeners.indexOf(cb);
                if (idx >= 0) listeners.splice(idx, 1);
            };
        },
        // 還原真實 Firebase Auth 9.22.0 行為：等初始化完成後，
        // 只有在 currentUser 已經是匿名帳號時才沿用；若是 Google 帳號反而會新建匿名帳號覆寫掉！
        async signInAnonymously() {
            anonCalls++;
            await initPromise;
            if (auth.currentUser && auth.currentUser.isAnonymous) {
                return { user: auth.currentUser };
            }
            const anonUser = {
                uid: `anon-${anonCalls}`,
                isAnonymous: true,
                displayName: null,
                email: null,
                photoURL: null,
            };
            auth.currentUser = anonUser;
            notify(anonUser);
            return { user: anonUser };
        },
        async signInWithPopup() {
            const googleUser = {
                uid: 'google-popup-uid',
                isAnonymous: false,
                displayName: '彈窗老師',
                email: 'popup@smes.tyc.edu.tw',
                photoURL: '',
            };
            auth.currentUser = googleUser;
            notify(googleUser);
            return { user: googleUser, additionalUserInfo: { isNewUser: false } };
        },
        async signOut() {
            auth.currentUser = null;
            notify(null);
        },
    };

    const finishHydrate = () => {
        hydrated = true;
        auth.currentUser = restoredUser;
        resolveHydrate();
        notify(restoredUser);
    };

    if (hydrateDelayMs === 0) {
        finishHydrate();
    } else {
        setTimeout(finishHydrate, hydrateDelayMs);
    }

    return auth;
}

function createEnv(authOpts) {
    const auth = createFakeAuth(authOpts);
    const store = new Map();
    const localStorage = {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => { store.set(k, String(v)); },
        removeItem: (k) => { store.delete(k); },
    };
    const firebase = {
        apps: [],
        initializeApp: () => ({}),
        app: () => ({}),
        auth: Object.assign(() => auth, {
            GoogleAuthProvider: function () { this.setCustomParameters = () => {}; },
        }),
        firestore: () => ({}),
    };
    const ctx = {
        window: null,
        self: null,
        firebase,
        localStorage,
        location: { hostname: 'localhost' },
        navigator: { onLine: true },
        document: { querySelector: () => null },
        console: { log() {}, warn() {}, error() {} },
        setTimeout,
        clearTimeout,
        addEventListener() {},
        dispatchEvent() {},
        CustomEvent: function (t, o) { this.type = t; this.detail = o?.detail; },
    };
    ctx.window = ctx;
    ctx.self = ctx;
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync('js/firebase-config.js', 'utf8'), ctx);
    return { ctx, auth, store };
}

(async () => {
    await test('已登入 Google 老師在重新載入時（IndexedDB 非同步還原），不可被匿名登入覆寫', async () => {
        const teacher = {
            uid: 'teacher-google-001',
            isAnonymous: false,
            displayName: '石門阿凱老師',
            email: 'teacher@smes.tyc.edu.tw',
            photoURL: '',
        };
        const { ctx, auth } = createEnv({ restoredUser: teacher, hydrateDelayMs: 30 });
        assert.equal(await ctx.FirebaseConfig.initialize(), true);
        // 模擬 firebase-sync.js 的 initFirebaseAndSync：initialize() 完立刻呼叫 signIn()
        const uid = await ctx.FirebaseConfig.signIn();
        assert.equal(auth.anonCalls, 0, '不應呼叫 firebaseAuth.signInAnonymously() 覆寫 Google 登入');
        assert.equal(uid, 'teacher-google-001', '應保留老師原本的 Google uid');
        assert.equal(auth.currentUser.isAnonymous, false, 'SDK 的 currentUser 必須維持非匿名');
        assert.equal(ctx.FirebaseConfig.isGoogleUser(), true, 'isGoogleUser() 必須維持 true');
        assert.equal(ctx.FirebaseConfig.getCurrentProfile().email, 'teacher@smes.tyc.edu.tw');
    });

    await test('已存在的匿名訪客在非同步還原後直接沿用，不重複建立新匿名帳號', async () => {
        const existingAnon = { uid: 'anon-existing-77', isAnonymous: true, displayName: null, email: null, photoURL: null };
        const { ctx, auth } = createEnv({ restoredUser: existingAnon, hydrateDelayMs: 25 });
        await ctx.FirebaseConfig.initialize();
        const uid = await ctx.FirebaseConfig.signIn();
        assert.equal(auth.anonCalls, 0, '既有匿名帳號應直接沿用');
        assert.equal(uid, 'anon-existing-77');
        assert.equal(ctx.FirebaseConfig.isGoogleUser(), false);
    });

    await test('確實未登入的全新訪客，在還原確認為 null 後才會建立一次匿名帳號（並發不重複）', async () => {
        const { ctx, auth } = createEnv({ restoredUser: null, hydrateDelayMs: 25 });
        await ctx.FirebaseConfig.initialize();
        const [uid1, uid2] = await Promise.all([
            ctx.FirebaseConfig.signIn(),
            ctx.FirebaseConfig.signIn(),
        ]);
        assert.equal(auth.anonCalls, 1, '並發呼叫只應建立 1 次匿名帳號');
        assert.equal(uid1, 'anon-1');
        assert.equal(uid2, 'anon-1');
        assert.equal(ctx.FirebaseConfig.isGoogleUser(), false);
    });

    await test('等待還原期間若老師主動按下 Google 登入，匿名登入不可反過來蓋掉 Google 身分', async () => {
        const { ctx, auth } = createEnv({ restoredUser: null, hydrateDelayMs: 40 });
        await ctx.FirebaseConfig.initialize();
        const anonTask = ctx.FirebaseConfig.signIn();
        // 模擬老師在還原完成前按下 Google 登入
        const googleProfile = await ctx.FirebaseConfig.signInWithGoogle();
        const anonResult = await anonTask;
        assert.equal(googleProfile.uid, 'google-popup-uid');
        assert.equal(auth.anonCalls, 0, '老師已進行 Google 登入時不可再發起匿名登入');
        assert.equal(anonResult, 'google-popup-uid');
        assert.equal(auth.currentUser.isAnonymous, false);
        assert.equal(ctx.FirebaseConfig.isGoogleUser(), true);
    });

    await test('認證狀態同步就緒時也能正確保留 Google 老師帳號', async () => {
        const teacher = {
            uid: 'teacher-sync-002',
            isAnonymous: false,
            displayName: '同步老師',
            email: 'sync@smes.tyc.edu.tw',
            photoURL: '',
        };
        const { ctx, auth } = createEnv({ restoredUser: teacher, hydrateDelayMs: 0 });
        await ctx.FirebaseConfig.initialize();
        const uid = await ctx.FirebaseConfig.signIn();
        assert.equal(auth.anonCalls, 0);
        assert.equal(uid, 'teacher-sync-002');
        assert.equal(ctx.FirebaseConfig.isGoogleUser(), true);
    });

    console.log(`✅ 登入還原回歸測試通過：${passed} 項`);
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
