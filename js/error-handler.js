/**
 * 錯誤處理模組 (Error Handler)
 * 統一處理應用程式中的各種錯誤
 * 
 * @version 1.0.0
 * @since 2026-01-13
 */

const ErrorHandler = (function () {
    'use strict';

    // 錯誤類型定義
    const ErrorTypes = {
        STORAGE: 'storage',
        NETWORK: 'network',
        VALIDATION: 'validation',
        RENDER: 'render',
        PERMISSION: 'permission',
        TIMEOUT: 'timeout',
        UNKNOWN: 'unknown'
    };

    // 錯誤訊息對照表
    const ErrorMessages = {
        [ErrorTypes.STORAGE]: {
            title: '儲存失敗',
            message: '資料儲存失敗，請重試',
            icon: '💾'
        },
        [ErrorTypes.NETWORK]: {
            title: '網路異常',
            message: '網路連線異常，請檢查連線',
            icon: '🌐'
        },
        [ErrorTypes.VALIDATION]: {
            title: '驗證失敗',
            message: '輸入資料有誤，請檢查',
            icon: '⚠️'
        },
        [ErrorTypes.RENDER]: {
            title: '顯示異常',
            message: '畫面載入異常，請重新整理',
            icon: '🖥️'
        },
        [ErrorTypes.PERMISSION]: {
            title: '權限不足',
            message: '您沒有執行此操作的權限',
            icon: '🔒'
        },
        [ErrorTypes.TIMEOUT]: {
            title: '操作逾時',
            message: '操作時間過長，請稍後再試',
            icon: '⏱️'
        },
        [ErrorTypes.UNKNOWN]: {
            title: '未知錯誤',
            message: '發生未知錯誤，請重新整理頁面',
            icon: '❓'
        }
    };

    // 錯誤歷史記錄
    const errorHistory = [];
    const MAX_HISTORY = 50;

    // 設定
    let config = {
        showNotification: true,
        logToConsole: true,
        reportEnabled: false,
        reportEndpoint: '/api/errors'
    };

    /**
     * 記錄錯誤到歷史
     */
    function logToHistory(errorInfo) {
        if (errorHistory.length >= MAX_HISTORY) {
            errorHistory.shift();
        }
        errorHistory.push({
            ...errorInfo,
            timestamp: new Date().toISOString(),
            userAgent: navigator.userAgent,
            url: window.location.href
        });
    }

    /**
     * 顯示錯誤通知
     */
    function showErrorNotification(type, customMessage) {
        const errorInfo = ErrorMessages[type] || ErrorMessages[ErrorTypes.UNKNOWN];
        const message = customMessage || errorInfo.message;

        // 使用全域通知系統（如果存在）
        if (typeof NotificationSystem !== 'undefined' && NotificationSystem.error) {
            NotificationSystem.error(`${errorInfo.icon} ${message}`);
        } else if (typeof showNotification === 'function') {
            showNotification(message, 'error');
        } else {
            // 簡易 fallback
            console.warn(`[錯誤通知] ${message}`);

            // 建立簡易通知
            const notification = document.createElement('div');
            notification.className = 'error-handler-notification';
            // 訊息可能夾帶使用者輸入的文字，跳脫後才放進 HTML（這裡不依賴其他檔案的 escapeHtml）
            const safeMessage = String(message == null ? '' : message)
                .replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
            notification.innerHTML = `
                <span class="error-icon">${errorInfo.icon}</span>
                <span class="error-message">${safeMessage}</span>
                <button class="error-close" onclick="this.parentElement.remove()">✕</button>
            `;
            notification.style.cssText = `
                position: fixed;
                top: 20px;
                right: 20px;
                background: linear-gradient(135deg, #fee2e2, #fecaca);
                color: #991b1b;
                padding: 12px 20px;
                border-radius: 8px;
                box-shadow: 0 4px 15px rgba(239, 68, 68, 0.3);
                display: flex;
                align-items: center;
                gap: 10px;
                z-index: 10000;
                animation: slideIn 0.3s ease;
                font-family: 'Noto Sans TC', sans-serif;
            `;
            document.body.appendChild(notification);

            // 自動移除
            setTimeout(() => notification.remove(), 5000);
        }
    }

    /**
     * 發送錯誤報告
     */
    async function reportError(errorInfo) {
        if (!config.reportEnabled) return;

        try {
            await fetch(config.reportEndpoint, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    ...errorInfo,
                    appVersion: window.APP_VERSION || 'unknown',
                    timestamp: new Date().toISOString()
                })
            });
        } catch (e) {
            // 靜默失敗，避免無限錯誤循環
            console.warn('[ErrorHandler] 無法發送錯誤報告:', e.message);
        }
    }

    /**
     * 格式化錯誤堆疊
     */
    function formatStack(error) {
        if (!error || !error.stack) return '';

        return error.stack
            .split('\n')
            .slice(0, 5)
            .join('\n');
    }

    // Service Worker 是可選的離線能力；瀏覽器在離線、私密模式或短暫網路
    // 中斷時可能只回報 sw.js load failed，不應把它誤判成 App 重大故障。
    function isServiceWorkerUpdateError(error, context = '') {
        const text = `${error?.name || ''} ${error?.message || ''} ${context}`;
        const mentionsServiceWorker = /service\s*worker|(?:^|[/\s])sw\.js\b/i.test(text);
        const isFetchFailure = /load failed|failed to update|fetch(?:ing)? the script|unknown error.*fetch|networkerror|network error/i.test(text);
        return mentionsServiceWorker && isFetchFailure;
    }

    // 僅在錯誤堆疊或上下文能確認來自 Firestore SDK 時，才把其內部快取
    // 斷言排除於一般應用程式錯誤通知之外。這不代表任何特定資料操作成功。
    function isFirestoreCacheAssertion(error, context = '') {
        const text = `${error?.name || ''} ${error?.message || ''} ${context} ${error?.stack || ''}`;
        const internalAssertion = /FIRESTORE\s*\(\d+\.\d+\.\d+\)\s*INTERNAL ASSERTION FAILED:\s*Unexpected state/i.test(text)
            && /firestore(?:-compat)?\.js/i.test(text);
        const incompatiblePersistence = /A newer version of the Firestore SDK was previously used/i.test(text)
            && /persisted data is not compatible with the version of the SDK/i.test(text)
            && /persistence disabled/i.test(text);
        return internalAssertion || incompatiblePersistence;
    }

    // Firestore 離線快取是用瀏覽器裡的小資料庫（IndexedDB）存的。iPhone 的
    // Safari 或臉書／LINE 內建瀏覽器有時打不開它，SDK 會丟出
    // 「IndexedDB transaction 'createOrUpgrade' failed」這類訊息後改用記憶體快取，
    // 雲端同步照常可用。這個訊息格式只有 Firestore SDK 會產生，而且只在沒人接住
    // （unhandledrejection）時才排除；班級小管家自己接住的錯誤仍照常通報。
    function isFirestoreIndexedDbOpenError(error) {
        return /^IndexedDB transaction '[^']+' failed:/i.test(String(error?.message || ''));
    }

    // Firebase Auth 9 compat 在手機（尤其 Android Chrome）上，登入彈窗被判定
    // 「已關閉」後，Google 帳號選擇結果才慢一步回來；SDK 仍會完成登入，但內部
    // 找不到等待中的 Promise 而丟出此斷言。只在堆疊確認來自 Auth SDK 時排除，
    // 登入後續流程由 firebase-config.js 的「慢一步登入」補接處理。
    function isAuthPopupStaleAssertion(error, context = '') {
        const text = `${error?.message || ''} ${context} ${error?.stack || ''}`;
        return /INTERNAL ASSERTION FAILED:\s*Pending promise was never set/i.test(text)
            && /firebase-auth(?:-compat)?\.js/i.test(text);
    }

    // Firebase Auth 套件在開頁或背景自動檢查登入狀態／換發憑證時，若手機剛好斷網、
    // 切換網路或從 LINE 跳轉 Safari 中斷連線，會丟出 auth/network-request-failed
    // 的未處理 Promise 拒絕（2026-11-29 21:18 iPhone Safari，firebase-auth-compat.js:1:5177）。
    // 老師手動按登入按鈕的網路失敗已由 firebase-config.js 接住並顯示畫面提示；
    // 這裡只在確認來自 Auth SDK 背景且未經過本站程式時排除，不送誤報警報。
    function isAuthBackgroundNetworkError(error, context = '') {
        const isNetworkAuthErr = error?.code === 'auth/network-request-failed'
            || /auth\/network-request-failed/i.test(String(error?.message || ''));
        if (!isNetworkAuthErr) return false;
        const trace = `${context} ${error?.stack || ''}`;
        return /firebase-auth(?:-compat)?\.js/i.test(trace)
            && !/cagoooo\.github\.io\/class\//i.test(trace);
    }

    // App Check 背後的 Google reCAPTCHA 腳本在網路偏慢或電腦休眠喚醒時，
    // 背景換發防偽票證可能逾時並丟出「reCAPTCHA Timeout (b)」等未處理 Promise 拒絕
    // （2026-11-30 07:24 Windows Chrome，gstatic.com/recaptcha/.../recaptcha__zh_tw.js）。
    // App Check 失敗後會自動重試，不影響班級小管家功能；只在確認來自 reCAPTCHA 腳本且
    // 未經過本站程式時排除，不送誤報警報。
    function isRecaptchaTimeoutError(error, context = '') {
        if (!/reCAPTCHA\s+Timeout/i.test(String(error?.message || ''))) return false;
        const trace = `${context} ${error?.stack || ''}`;
        return /gstatic\.com\/recaptcha\//i.test(trace)
            && !/cagoooo\.github\.io\/class\//i.test(trace);
    }

    // App Check 使用 Google 的 Enterprise reCAPTCHA 背景評分，不會在本站表單建立驗證元件。
    // Android 訪客於 2026-11-30 回報的錯誤堆疊只指向 gstatic reCAPTCHA 腳本：
    //「reCAPTCHA has already been rendered in this element」。只排除這個外部來源例外；
    // 若堆疊經過本站程式，仍保留錯誤通知，避免遮住真正的應用程式問題。
    function isExternalRecaptchaDuplicateRenderError(error, context = '') {
        if (!/reCAPTCHA has already been rendered in this element/i.test(String(error?.message || ''))) return false;
        const trace = `${context} ${error?.stack || ''}`;
        return /gstatic\.com\/recaptcha\//i.test(trace)
            && !/cagoooo\.github\.io\/class\//i.test(trace);
    }

    // 手機把網頁放到背景、記憶體不夠或要省電時，瀏覽器會把網頁裡的小資料庫（IndexedDB）
    // 連線關掉。Firebase 登入套件下一次定時去讀登入狀態時就會丟出
    // 「The database connection is closing」，之後會自己重新連線，登入狀態不受影響。
    // 只在堆疊確認來自 Firebase 套件時排除；班級小管家自己的資料庫錯誤仍照常通報。
    function isFirebaseIdbClosing(error, context = '') {
        const text = `${error?.message || ''} ${context} ${error?.stack || ''}`;
        return /database connection is closing/i.test(String(error?.message || ''))
            && /gstatic\.com\/firebasejs\/|firebase-(?:auth|firestore|app)(?:-compat)?\.js/i.test(text);
    }

    // iPhone 的 App 內建瀏覽器（WKWebView）在網頁裡加自己的樣式表，等太久就丟出
    // 「Stylesheet append timeout」（2026-11-21 匿名訪客，同一台手機早上也有 webkit.messageHandlers 錯誤）。
    // 班級小管家與 Firebase 都沒有這段文字，錯誤也沒有任何檔案位置；只有在位置不是本站程式時才排除。
    const INJECTED_REJECTION_MESSAGES = [/^Stylesheet append timeout$/i];
    function isInjectedRejection(error, context = '') {
        const message = String(error?.message || '').trim();
        return INJECTED_REJECTION_MESSAGES.some(pattern => pattern.test(message))
            && !/cagoooo\.github\.io\/class\//i.test(`${context} ${error?.stack || ''}`);
    }

    // 瀏覽器擴充功能（例如 MetaMask 錢包）自己注入網頁的程式出錯：堆疊只有擴充功能的位址、
    // 沒有任何一般網址，跟班級小管家無關、也修不到。2026-11-26 10:17 Windows Chrome
    // 推了一張「Failed to connect to MetaMask」（chrome-extension://…/scripts/inpage.js）。
    // 全域 error 事件早就排除擴充功能腳本，這裡補上 Promise 拒絕這一路。
    const EXTENSION_URL = /(?:chrome|moz|safari|safari-web|ms-browser)-extension:\/\//i;
    function isExtensionRejection(error) {
        const stack = String(error?.stack || '');
        return EXTENSION_URL.test(stack) && !/(?:https?|file|blob):\/\//i.test(stack);
    }

    function promiseRejectionContext(error) {
        const stack = formatStack(error);
        const frame = stack.split('\n').slice(1).find(line =>
            /^\s*at\s/.test(line) || /^\s*[^@\n]*@(?:https?:\/\/|file:|blob:)/i.test(line)
        );
        return frame
            ? `Unhandled Promise Rejection @ ${frame.trim()}`
            : 'Unhandled Promise Rejection';
    }

    // 注入 CSS 樣式
    function injectStyles() {
        if (document.getElementById('error-handler-styles')) return;

        const style = document.createElement('style');
        style.id = 'error-handler-styles';
        style.textContent = `
            @keyframes slideIn {
                from {
                    opacity: 0;
                    transform: translateX(100px);
                }
                to {
                    opacity: 1;
                    transform: translateX(0);
                }
            }
            
            .error-handler-notification .error-close {
                background: none;
                border: none;
                color: #991b1b;
                cursor: pointer;
                padding: 4px;
                font-size: 14px;
                opacity: 0.7;
                transition: opacity 0.2s;
            }
            
            .error-handler-notification .error-close:hover {
                opacity: 1;
            }
        `;
        document.head.appendChild(style);
    }

    // 全域錯誤捕獲
    function setupGlobalErrorHandlers() {
        // 捕獲未處理的 Promise 錯誤
        window.addEventListener('unhandledrejection', (event) => {
            // 沒帶任何原因的拒絕（undefined／null）：沒有訊息、沒有檔案位置，無從追查，多半是瀏覽器或外掛自己的程式。
            // 原本會包成「未提供 Promise rejection 原因」推一張 Google Chat 錯誤卡（2026-11-22 12:14 iPhone Safari）。
            // 帶了任何內容（錯誤物件、文字）照常通報。
            if (event.reason === undefined || event.reason === null) {
                event.preventDefault();
                if (config.logToConsole) {
                    console.warn('[ErrorHandler] 忽略沒有附帶原因的 Promise 拒絕');
                }
                return;
            }
            // Firebase App Check 套件（9.22.0）定時換新票證的程式重新排程時，會用 reject("cancelled")
            // 取消上一輪還在等的工作，但那個 Promise 沒有人接住，瀏覽器就當成未處理錯誤。
            // 2026-11-26 04:15、06:13 兩位匿名訪客（Mac Chrome 145）各推一張「錯誤: cancelled」Chat 卡。
            // 只排除「單純一串 cancelled 文字」；本站與 Firebase 自己的錯誤都是錯誤物件，照常通報。
            if (event.reason === 'cancelled') {
                event.preventDefault();
                if (config.logToConsole) {
                    console.warn('[ErrorHandler] 忽略 App Check 套件取消換票的拒絕（不影響網站使用）');
                }
                return;
            }
            const reason = event.reason instanceof Error
                ? event.reason
                : new Error(String(event.reason || '未提供 Promise rejection 原因'));
            const context = promiseRejectionContext(reason);
            if (isInjectedRejection(reason, context)) {
                event.preventDefault();
                if (config.logToConsole) {
                    console.warn('[ErrorHandler] 忽略 App 內建瀏覽器自己的樣式載入逾時：' + reason.message);
                }
                return;
            }
            if (isExtensionRejection(reason)) {
                event.preventDefault();
                if (config.logToConsole) {
                    console.warn('[ErrorHandler] 忽略瀏覽器擴充功能自己的錯誤：' + reason.message);
                }
                return;
            }
            if (isServiceWorkerUpdateError(reason, context)) {
                event.preventDefault();
                if (config.logToConsole) {
                    console.warn('[ErrorHandler] 忽略 Service Worker 更新載入失敗（不影響網站使用）');
                }
                return;
            }
            if (isFirestoreCacheAssertion(reason, context)) {
                event.preventDefault();
                if (config.logToConsole) {
                    console.warn('[ErrorHandler] Firestore 離線快取版本不相容，已改用記憶體快取');
                }
                return;
            }
            if (isFirestoreIndexedDbOpenError(reason)) {
                event.preventDefault();
                if (config.logToConsole) {
                    console.warn('[ErrorHandler] Firestore 離線快取打不開，已改用記憶體快取');
                }
                return;
            }
            if (isFirebaseIdbClosing(reason, context)) {
                event.preventDefault();
                if (config.logToConsole) {
                    console.warn('[ErrorHandler] 瀏覽器關閉了 Firebase 的本機資料庫連線，SDK 會自動重新連線');
                }
                return;
            }
            if (isAuthPopupStaleAssertion(reason, context)) {
                event.preventDefault();
                if (config.logToConsole) {
                    console.warn('[ErrorHandler] 忽略 Google 登入彈窗慢一步回傳的 SDK 內部斷言');
                }
                return;
            }
            if (isAuthBackgroundNetworkError(reason, context)) {
                event.preventDefault();
                if (config.logToConsole) {
                    console.warn('[ErrorHandler] 忽略 Firebase Auth 背景連線因網路中斷產生的失敗（不影響網站使用）');
                }
                return;
            }
            if (isRecaptchaTimeoutError(reason, context)) {
                event.preventDefault();
                if (config.logToConsole) {
                    console.warn('[ErrorHandler] 忽略 reCAPTCHA 背景驗證逾時（不影響網站使用）');
                }
                return;
            }
            ErrorHandler.handle(
                reason,
                ErrorTypes.UNKNOWN,
                context
            );
        });

        // 捕獲全域腳本錯誤
        window.addEventListener('error', (event) => {
            // 忽略資源載入錯誤
            if (event.target && (event.target.tagName === 'IMG' || event.target.tagName === 'SCRIPT')) {
                return;
            }

            // Safari 對跨網域腳本或瀏覽器擴充功能的錯誤，可能只提供
            //「Script error.」且隱藏來源與 Error 物件。這類事件無法定位，
            // 不應視為應用程式重大故障並送出 Webhook 警報。
            const isOpaqueCrossOriginError =
                event.message === 'Script error.' &&
                !event.filename &&
                event.lineno === 0 &&
                event.colno === 0 &&
                !event.error;

            if (isOpaqueCrossOriginError) {
                if (config.logToConsole) {
                    console.warn('[ErrorHandler] 忽略無法定位的跨網域腳本錯誤');
                }
                return;
            }

            // 臉書、LINE 等 App 內建瀏覽器會在網頁裡偷偷注入自己的腳本
            // （例如 iabjs://navigation_performance_logger_android），
            // 這些腳本自己出錯（像「Java object is gone」）跟班級小管家無關，
            // 也修不到，就不送警報；瀏覽器擴充功能的腳本同理。
            // iPhone 的 App 內建瀏覽器（LINE、臉書等用的 WKWebView）以 evaluateJavaScript 注入腳本，
            // 出錯時會記在「網頁本身的第 1 行」；我們每個頁面第 1 行都是 <!DOCTYPE html>，不可能是自己的程式。
            // 它們常呼叫 window.webkit.messageHandlers（班級小管家從沒用過），在一般 Safari 裡不存在就丟錯。
            const filename = String(event.filename || '');
            const pagePath = filename.split('#')[0].split('?')[0];
            const isPageLineOne = Number(event.lineno) === 1 && /^https?:\/\/[^/]+\/.*(\.html?|\/)$/i.test(pagePath);
            const isInjectedScriptError =
                (/^[a-z][a-z0-9+.-]*:\/\//i.test(filename) && !/^https?:\/\//i.test(filename)) ||
                /Java object is gone|window\.webkit\.messageHandlers/i.test(String(event.message || '')) ||
                isPageLineOne;

            if (isInjectedScriptError) {
                if (config.logToConsole) {
                    console.warn('[ErrorHandler] 忽略內建瀏覽器或擴充功能注入腳本的錯誤：' + filename);
                }
                return;
            }

            if (isFirestoreCacheAssertion(event.error || new Error(event.message), event.filename)) {
                event.preventDefault();
                if (config.logToConsole) {
                    console.warn('[ErrorHandler] Firestore 離線快取版本不相容，已改用記憶體快取');
                }
                return;
            }

            if (isExternalRecaptchaDuplicateRenderError(event.error || new Error(event.message), event.filename)) {
                event.preventDefault();
                if (config.logToConsole) {
                    console.warn('[ErrorHandler] 略過未經本站程式的 Google reCAPTCHA 重複元件例外');
                }
                return;
            }

            ErrorHandler.handle(
                event.error || new Error(event.message),
                ErrorTypes.UNKNOWN,
                `Global Error at ${event.filename || 'unknown'}:${event.lineno || 0}:${event.colno || 0}`
            );
        });
    }

    // 初始化
    injectStyles();
    setupGlobalErrorHandlers();

    return {
        // 暴露錯誤類型常數
        ErrorTypes,

        /**
         * 設定配置
         * @param {Object} newConfig - 新配置
         */
        configure(newConfig) {
            config = { ...config, ...newConfig };
        },

        /**
         * 統一錯誤處理
         * @param {Error|string} error - 錯誤物件或訊息
         * @param {string} type - 錯誤類型
         * @param {string} context - 錯誤發生的上下文
         * @param {Object} options - 額外選項
         */
        handle(error, type = ErrorTypes.UNKNOWN, context = '', options = {}) {
            const errorObj = error instanceof Error ? error : new Error(String(error));
            const errorType = ErrorTypes[type.toUpperCase()] || type || ErrorTypes.UNKNOWN;

            // 忽略特定的良性環境錯誤，避免造成警報噪音 (例如 IndexedDB 被外部/使用者請求刪除)
            //
            // Safari/WebKit 的 IndexedDB 有已知的暫時性內部錯誤，常由 Firebase SDK
            // （Auth / Firestore 離線持久化）自己內部使用 IDB 時丟出，並以
            // unhandledrejection 形式浮上來。這類錯誤：
            //   ① 屬瀏覽器引擎層級的暫時故障，應用程式端無法（也不需）修復；
            //   ② 本 App 的資料層 (ClassDB.load/save) 皆有 localStorage 保底，
            //      資料與功能不受影響；
            // 因此視為良性噪音，不送出 Webhook 警報、也不彈紅色錯誤通知。
            const ignorePatterns = [
                /database deleted by request of the user/i,
                /indexeddb database.*deleted by request/i,
                /internal error was encountered in the indexed database/i,
                /connection to indexed database server lost/i,
                /without an in-progress transaction/i,
                /attempt to get records from database/i,
                /Java object is gone/i,
                // Safari 在音訊裝置忙碌（藍牙耳機切換、別的程式占用喇叭）時，
                // AudioContext.resume() 會被拒絕為「Failed to start the audio device」。
                // 只代表這一次沒聲音，下次操作會自動再試；2026-12-15 Mac Safari 點數頁誤報過一次。
                /^Failed to start the audio device\.?$/i
            ];
            const shouldIgnore = ignorePatterns.some(pattern => pattern.test(errorObj.message));
            if (shouldIgnore) {
                if (config.logToConsole) {
                    console.warn(`[ErrorHandler] 忽略預期內的良性環境錯誤: ${errorObj.message}`);
                }
                return;
            }

            if (isServiceWorkerUpdateError(errorObj, context)) {
                if (config.logToConsole) {
                    console.warn(`[ErrorHandler] 忽略 Service Worker 更新載入失敗: ${errorObj.message}`);
                }
                return;
            }

            if (isFirestoreCacheAssertion(errorObj, context)) {
                if (config.logToConsole) {
                    console.warn(`[ErrorHandler] 忽略 Firestore 離線快取相容性訊息: ${errorObj.message}`);
                }
                return;
            }

            // 頁面從瀏覽器暫存恢復後 Firestore 已自行關閉；資料仍在本機，
            // 重新整理即恢復，不是程式故障（firebase-config.js 會在恢復時自動重整）。
            if (/^The client has already been terminated\.?$/i.test(String(errorObj?.message || '').trim())) {
                if (config.logToConsole) {
                    console.warn(`[ErrorHandler] 忽略頁面暫存恢復後的 Firestore 已關閉訊息: ${errorObj.message}`);
                }
                return;
            }

            if (isFirebaseIdbClosing(errorObj, context)) {
                if (config.logToConsole) {
                    console.warn(`[ErrorHandler] 忽略瀏覽器關閉 Firebase 本機資料庫連線: ${errorObj.message}`);
                }
                return;
            }

            if (isAuthPopupStaleAssertion(errorObj, context)) {
                if (config.logToConsole) {
                    console.warn(`[ErrorHandler] 忽略 Google 登入彈窗慢一步回傳的 SDK 內部斷言: ${errorObj.message}`);
                }
                return;
            }

            let severity = options.severity || 'critical';
            if (errorType === ErrorTypes.VALIDATION || errorType === ErrorTypes.NETWORK) {
                severity = 'warning';
            }

            // 使用情形通知：系統錯誤（同訊息每場一次、每場上限；通知失敗不可影響錯誤處理）。
            // 寵物模組會附上功能／操作標籤，讓 webhook 能和一般系統錯誤區分；
            // skipUsageNotify 僅供需要自行送出專用事件的模組避免重複通知。
            try {
                if (window.UsageNotify && options.skipUsageNotify !== true) {
                    const notifyDetails = {};
                    ['feature', 'operation', 'petAction', 'classId', 'className', 'failureStage']
                        .forEach(key => { if (options[key] != null) notifyDetails[key] = options[key]; });
                    UsageNotify.error(errorObj.message, context, severity, notifyDetails);
                }
            } catch (e) { /* ignore */ }

            const errorInfo = {
                type: errorType,
                message: errorObj.message,
                stack: formatStack(errorObj),
                context,
                ...options
            };

            // 記錄到歷史
            logToHistory(errorInfo);

            // 控制台輸出
            if (config.logToConsole) {
                console.error(`[${errorType.toUpperCase()}] ${context}:`, errorObj);
            }

            // 顯示通知
            if (config.showNotification && options.silent !== true) {
                const customMessage = options.customMessage ||
                    (errorType === ErrorTypes.VALIDATION || errorType === ErrorTypes.UNKNOWN ? errorObj.message : null);
                showErrorNotification(errorType, customMessage);
            }

            // 發送錯誤報告
            reportError(errorInfo);

            // 發送事件（如果 EventBus 存在）
            if (typeof EventBus !== 'undefined') {
                EventBus.emit('error', errorInfo);
            }
        },

        /**
         * 創建包裝的安全執行函數
         * @param {Function} fn - 要包裝的函數
         * @param {string} context - 上下文描述
         * @returns {Function} - 包裝後的函數
         */
        wrap(fn, context = '') {
            return (...args) => {
                try {
                    const result = fn(...args);

                    // 處理 Promise
                    if (result && typeof result.catch === 'function') {
                        return result.catch(error => {
                            this.handle(error, ErrorTypes.UNKNOWN, context);
                            throw error;
                        });
                    }

                    return result;
                } catch (error) {
                    this.handle(error, ErrorTypes.UNKNOWN, context);
                    throw error;
                }
            };
        },

        /**
         * 創建帶錯誤處理的 async 函數包裝
         * @param {Function} asyncFn - async 函數
         * @param {string} type - 錯誤類型
         * @param {string} context - 上下文描述
         * @returns {Function} - 包裝後的函數
         */
        wrapAsync(asyncFn, type = ErrorTypes.UNKNOWN, context = '') {
            return async (...args) => {
                try {
                    return await asyncFn(...args);
                } catch (error) {
                    this.handle(error, type, context);
                    return null;
                }
            };
        },

        /**
         * 安全執行函數（不拋出錯誤）
         * @param {Function} fn - 要執行的函數
         * @param {*} defaultValue - 錯誤時的預設返回值
         * @param {string} context - 上下文描述
         * @returns {*} - 函數結果或預設值
         */
        safeExecute(fn, defaultValue = null, context = '') {
            try {
                return fn();
            } catch (error) {
                this.handle(error, ErrorTypes.UNKNOWN, context, { silent: true });
                return defaultValue;
            }
        },

        /**
         * 驗證資料並在失敗時拋出錯誤
         * @param {*} value - 要驗證的值
         * @param {Function} validator - 驗證函數
         * @param {string} message - 錯誤訊息
         * @throws {Error}
         */
        validate(value, validator, message = '驗證失敗') {
            if (!validator(value)) {
                const error = new Error(message);
                this.handle(error, ErrorTypes.VALIDATION, 'Validation');
                throw error;
            }
            return value;
        },

        /**
         * 斷言條件為真
         * @param {boolean} condition - 條件
         * @param {string} message - 錯誤訊息
         * @throws {Error}
         */
        assert(condition, message = '斷言失敗') {
            if (!condition) {
                const error = new Error(message);
                this.handle(error, ErrorTypes.VALIDATION, 'Assertion');
                throw error;
            }
        },

        /**
         * 取得錯誤歷史記錄
         * @returns {Array} - 錯誤歷史
         */
        getHistory() {
            return [...errorHistory];
        },

        /**
         * 清除錯誤歷史
         */
        clearHistory() {
            errorHistory.length = 0;
        },

        /**
         * 匯出錯誤報告
         * @returns {string} - JSON 格式的錯誤報告
         */
        exportReport() {
            return JSON.stringify({
                appVersion: window.APP_VERSION || 'unknown',
                exportTime: new Date().toISOString(),
                errors: errorHistory
            }, null, 2);
        }
    };
})();

// 掛載到全域
window.ErrorHandler = ErrorHandler;

// 快捷方法
window.handleError = (error, type, context) => ErrorHandler.handle(error, type, context);

// 初始化訊息
console.log('✅ ErrorHandler 錯誤處理模組已載入');
