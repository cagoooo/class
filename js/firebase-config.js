/**
 * Firebase 配置模組 v2
 * Firebase Configuration Module
 */

// Firebase 配置
const firebaseConfig = {
    apiKey: "__FIREBASE_API_KEY__",
    authDomain: "__FIREBASE_AUTH_DOMAIN__",
    projectId: "__FIREBASE_PROJECT_ID__",
    storageBucket: "__FIREBASE_PROJECT_ID__.firebasestorage.app",
    messagingSenderId: "__FIREBASE_MESSAGING_SENDER_ID__",
    appId: "__FIREBASE_APP_ID__"
};

// v3.74.5 App Check：讓資料庫與雲端函式能分辨「真的從這個網站來的連線」。
// reCAPTCHA 企業版金鑰只登記了 cagoooo.github.io（網站金鑰本來就是公開的，不是密碼）；
// 本機與其他網址不啟用，否則每次換發票證都會失敗、在主控台一直報錯。
// 目前只送出驗證、不擋人：要等統計確認幾乎所有連線都通過，才會在後台開啟強制檢查。
const APP_CHECK_SITE_KEY = '6Ld13zAuAAAAAJsfm00p6Ehh06EU1GUy1MRvbLJn';
let appCheckActive = false;
function activateAppCheck() {
    try {
        if (appCheckActive) return true;
        if (location.hostname !== 'cagoooo.github.io') return false;
        // 舊版主頁面沒有載入 App Check 程式（GitHub Pages 不看 ?v=，可能拿到舊頁面配新程式）：直接略過
        if (typeof firebase.appCheck !== 'function' || !firebase.appCheck.ReCaptchaEnterpriseProvider) return false;
        firebase.appCheck().activate(new firebase.appCheck.ReCaptchaEnterpriseProvider(APP_CHECK_SITE_KEY), true);
        appCheckActive = true;
        return true;
    } catch (e) {
        console.warn('App Check 啟用失敗（不影響使用）:', e && e.message);
        return false;
    }
}

// Firebase 實例
let firebaseApp = null;
let firebaseAuth = null;
let firebaseDb = null;
let currentUserId = null;
let currentUserProfile = null; // { uid, displayName, email, photoURL, isAnonymous }
let authStateReadyPromise = null;
let anonymousSignInInFlight = null;
let googleSignInInFlight = false;

function syncUserState(user) {
    if (user) {
        currentUserId = user.uid;
        currentUserProfile = {
            uid: user.uid,
            displayName: user.displayName || (user.isAnonymous ? '訪客' : '老師'),
            email: user.email || '',
            photoURL: user.photoURL || '',
            isAnonymous: user.isAnonymous,
        };
    } else {
        currentUserId = null;
        currentUserProfile = null;
    }
}

function waitForAuthReady() {
    if (authStateReadyPromise) return authStateReadyPromise;
    return Promise.resolve((firebaseAuth && firebaseAuth.currentUser) || null);
}

/**
 * 初始化 Firebase
 */
async function initializeFirebase() {
    try {
        if (typeof firebase === 'undefined') {
            console.error('Firebase SDK 尚未載入');
            return false;
        }

        if (!firebase.apps.length) {
            firebaseApp = firebase.initializeApp(firebaseConfig);
        } else {
            firebaseApp = firebase.app();
        }
        // 要在第一次用登入、資料庫之前啟用，連線才會帶上驗證票證
        activateAppCheck();

        firebaseAuth = firebase.auth();
        firebaseDb = firebase.firestore();
        // v3.67.0 同一台電腦多位老師：Google 帳號一確定（含開頁時記住的登入），先確認這台的班級資料屬於誰，
        // 不是這位老師的就收好、換成他自己的，切換完成前所有同步都會被 canWriteCloud 擋下。
        // v3.75.7 同步記錄「初次認證還原完成」的 Promise：v3.75.4 拿掉 Firestore enablePersistence 等待後，
        // 初始化變成同步返回，若立刻執行匿名登入備援會看到 currentUser 還是 null，進而呼叫
        // firebaseAuth.signInAnonymously() 把瀏覽器裡記住的 Google 老師帳號整個覆蓋成匿名訪客。
        if (!authStateReadyPromise) {
            authStateReadyPromise = new Promise((resolve) => {
                let settled = false;
                firebaseAuth.onAuthStateChanged((user) => {
                    syncUserState(user);
                    if (user && !user.isAnonymous) window.AccountVault?.claim?.(user.uid);
                    if (!settled) {
                        settled = true;
                        resolve(user || null);
                    }
                });
            });
        }

        // v3.75.4：改用 Firestore 預設記憶體快取，不再啟用 IndexedDB 多分頁離線持久化（enablePersistence）。
        // 班級小管家的離線資料全部存在 localStorage 與專屬還原／抽屜資料庫，且沒有任何即時監聽（onSnapshot），
        // 同步讀取一律走 { source: 'server' }，不需要 Firestore 自己的 IndexedDB 快取。
        // Firestore 9.22.0 開啟 synchronizeTabs: true 後，多分頁或休眠喚醒時容易觸發快取指標漏段
        // （伺服器 21 段明明完整卻回傳 exists: false）與 AsyncQueue 內部斷言（INTERNAL ASSERTION FAILED），
        // 也會在 pagehide 自行關閉連線或於 iPhone App 內建瀏覽器打不開 IndexedDB。改用記憶體快取可根治這整類問題。

        console.log('✅ Firebase 初始化成功（Firestore 使用記憶體快取）');
        return true;
    } catch (error) {
        console.error('Firebase 初始化失敗:', error);
        return false;
    }
}

// 手機上 Google 登入彈窗可能先被判定「已關閉」，帳號選擇結果才慢一步回來，
// SDK 仍會完成登入。等候期間若出現新的 Google 使用者，就補走登入後續流程
// （記住帳號、登入通知、首次同步引導），否則老師會只看到右上角變成已登入。
const LATE_SIGN_IN_WAIT_MS = 60000;
let stopLateSignInWatch = null;

function watchLateGoogleSignIn(previousUid) {
    if (stopLateSignInWatch) stopLateSignInWatch();
    let unsubscribe = null;
    const timer = setTimeout(() => stopLateSignInWatch && stopLateSignInWatch(), LATE_SIGN_IN_WAIT_MS);
    const stop = () => {
        clearTimeout(timer);
        if (unsubscribe) unsubscribe();
        if (stopLateSignInWatch === stop) stopLateSignInWatch = null;
    };
    stopLateSignInWatch = stop;
    unsubscribe = firebaseAuth.onAuthStateChanged((user) => {
        if (!user || user.isAnonymous || user.uid === previousUid) return;
        stop();
        const profile = completeGoogleSignIn(user, false);
        console.log('✅ Google 登入在彈窗關閉後才完成，已補接登入流程');
        window.dispatchEvent(new CustomEvent('gauth:late-signin', { detail: profile }));
    });
}

function completeGoogleSignIn(user, isNewUser) {
    currentUserId = user.uid;
    currentUserProfile = {
        uid: user.uid,
        displayName: user.displayName || '老師',
        email: user.email || '',
        photoURL: user.photoURL || '',
        isAnonymous: false,
    };

    localStorage.setItem('firebaseUserId', currentUserId);
    localStorage.setItem('firebaseUserProfile', JSON.stringify(currentUserProfile));

    console.log('✅ Google 登入成功:', currentUserProfile.email);
    // 使用情形通知：老師登入（失敗不影響登入流程）
    try { if (window.UsageNotify) UsageNotify.login(currentUserProfile, isNewUser); } catch (e) { /* ignore */ }
    return currentUserProfile;
}

/**
 * Google 帳號登入（Popup 方式）
 */
// 上一次登入失敗的原因（使用者自己取消時是空的）：讓畫面告訴老師該怎麼辦，不要一律當成取消（v3.74.3）
let lastSignInError = '';
function getLastSignInError() { return lastSignInError; }

async function signInWithGoogle() {
    lastSignInError = '';
    if (!firebaseAuth) {
        console.error('Firebase Auth 尚未初始化');
        lastSignInError = navigator.onLine === false ? 'auth/network-request-failed' : 'not-ready';
        return null;
    }
    if (stopLateSignInWatch) stopLateSignInWatch();
    const previousUser = firebaseAuth.currentUser;
    const previousUid = previousUser && !previousUser.isAnonymous ? previousUser.uid : null;
    googleSignInInFlight = true;
    try {
        const provider = new firebase.auth.GoogleAuthProvider();
        provider.setCustomParameters({ prompt: 'select_account' });

        const userCredential = await firebaseAuth.signInWithPopup(provider);
        const isNewUser = !!(userCredential.additionalUserInfo && userCredential.additionalUserInfo.isNewUser);
        return completeGoogleSignIn(userCredential.user, isNewUser);
    } catch (error) {
        // 使用者關閉 Popup = 正常取消，不顯示錯誤；但手機上可能只是結果慢一步
        if (error.code === 'auth/popup-closed-by-user' ||
            error.code === 'auth/cancelled-popup-request') {
            watchLateGoogleSignIn(previousUid);
        } else {
            console.error('Google 登入失敗:', error);
            lastSignInError = String(error && error.code || 'unknown');
        }
        return null;
    } finally {
        googleSignInInFlight = false;
    }
}

/**
 * 登出
 */
async function signOutGoogle() {
    try {
        await firebaseAuth.signOut();
        currentUserId = null;
        currentUserProfile = null;
        localStorage.removeItem('firebaseUserId');
        localStorage.removeItem('firebaseUserProfile');
        console.log('✅ 已登出');
        return true;
    } catch (error) {
        console.error('登出失敗:', error);
        return false;
    }
}

/**
 * 匿名登入（Fallback / 離線模式）
 * v3.75.7：一律先等 Firebase Auth 從本機還原原本的登入狀態，確認真的沒有登入者才建立匿名帳號；
 * 已經是 Google（或既有匿名）登入者就直接沿用，絕不呼叫 firebaseAuth.signInAnonymously() 覆寫身分。
 */
async function signInAnonymously() {
    if (!firebaseAuth) return null;
    if (anonymousSignInInFlight) return anonymousSignInInFlight;
    anonymousSignInInFlight = (async () => {
        try {
            const restoredUser = await waitForAuthReady();
            const currentUser = firebaseAuth.currentUser || restoredUser;
            if (currentUser) {
                syncUserState(currentUser);
                console.log('已登入用戶:', currentUserId);
                return currentUserId;
            }
            // 老師正在操作 Google 登入或等候手機慢一步回傳時，不要插隊建立匿名帳號
            if (googleSignInInFlight || stopLateSignInWatch) {
                return currentUserId;
            }

            const userCredential = await firebaseAuth.signInAnonymously();
            syncUserState(userCredential.user);
            localStorage.setItem('firebaseUserId', currentUserId);
            console.log('✅ 匿名登入成功:', currentUserId);
            return currentUserId;
        } catch (error) {
            console.error('匿名登入失敗:', error);
            return null;
        } finally {
            anonymousSignInInFlight = null;
        }
    })();
    return anonymousSignInInFlight;
}

/**
 * 監聽認證狀態變化
 */
function onAuthStateChanged(callback) {
    if (firebaseAuth) {
        firebaseAuth.onAuthStateChanged((user) => {
            syncUserState(user);
            if (user) {
                console.log('用戶狀態 - 已登入:', user.email || '匿名');
            } else {
                console.log('用戶狀態 - 已登出');
            }
            if (callback) callback(user, currentUserProfile);
        });
    }
}

// 瀏覽器把頁面「暫存」(bfcache) 時，Firestore 9.22.0 的離線持久化會在 pagehide
// 自行關閉；老師切回來時畫面還在，資料庫連線卻已停用，之後每次同步都會拋出
// "The client has already been terminated."。恢復時若沒在上課操作就直接重新載入，
// 有計時器、全螢幕或對話框時先不打斷，同步改顯示「請重新整理」提示。
function isClientTerminated(error) {
    return /The client has already been terminated/i.test(String(error?.message || ''));
}

// Firestore SDK 內部狀態斷言（例如舊版分頁仍啟用多分頁 IndexedDB 快取時觸發）：
// 一旦發生，該分頁的 Firestore 佇列會永久失效直到重新整理，但老師本機資料完好無損。
function isFirestoreAssertion(error) {
    return /FIRESTORE\s*\(\d+\.\d+\.\d+\)\s*INTERNAL ASSERTION FAILED:\s*Unexpected state/i.test(String(error?.message || ''));
}

function isPageBusy() {
    try {
        if (typeof window.getTimerState === 'function' && window.getTimerState()?.running) return true;
        if (document.fullscreenElement || document.webkitFullscreenElement) return true;
        if (window.QuietChallenge?.isActive?.()) return true;
        if (window.CalmMusic?.isActive?.()) return true;   // 定時靜心進行中：重新載入會讓音樂突然斷掉
        if (document.querySelector('dialog[open]')) return true;
    } catch (e) { /* 判斷失敗就當作忙碌，寧可不重整 */ return true; }
    return false;
}

window.addEventListener('pageshow', (event) => {
    if (!event.persisted || !firebaseDb) return;
    if (!isPageBusy()) window.location.reload();
});

function getCurrentUserId() { return currentUserId; }
function getCurrentUserProfile() { return currentUserProfile; }
function getFirestoreDb() { return firebaseDb; }
function isFirebaseConnected() { return currentUserId !== null && firebaseDb !== null; }
function isGoogleUser() { return currentUserProfile && !currentUserProfile.isAnonymous; }
/**
 * 班級／學生資料能不能寫上雲端：只有 Google 帳號（非匿名）才可以。
 * 開頁自動建立的匿名身分只綁在這個瀏覽器，換裝置或清除瀏覽器資料就再也找不回，
 * 寫上雲端只會留下沒人認領的學生資料，所以匿名狀態的資料一律只留在這台裝置。
 * isConnected() 對匿名也是 true，任何「寫入」雲端的地方都要改用這個判斷。
 */
function canWriteCloud() {
    if (!isFirebaseConnected() || !isGoogleUser()) return false;
    // 這台電腦目前的班級資料不屬於這個帳號（或正在切換）：上傳會把別的老師的班級帶進這個帳號，下載會蓋掉別人的資料
    if (window.AccountVault && !window.AccountVault.owns(currentUserId)) return false;
    try {
        const user = firebaseAuth && firebaseAuth.currentUser;
        return !!(user && !user.isAnonymous && user.uid === currentUserId);
    } catch (e) { return false; }
}

// 導出
window.FirebaseConfig = {
    initialize: initializeFirebase,
    signIn: signInAnonymously,      // 舊相容性
    signInWithGoogle: signInWithGoogle,
    getLastSignInError: getLastSignInError,
    signOut: signOutGoogle,
    waitForAuthReady: waitForAuthReady,
    onAuthStateChanged: onAuthStateChanged,
    getCurrentUserId: getCurrentUserId,
    getCurrentProfile: getCurrentUserProfile,
    getDb: getFirestoreDb,
    isConnected: isFirebaseConnected,
    isGoogleUser: isGoogleUser,
    canWriteCloud: canWriteCloud,
    isClientTerminated: isClientTerminated,
    isFirestoreAssertion: isFirestoreAssertion,
    isPageBusy: isPageBusy,
};

