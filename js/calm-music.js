/**
 * calm-music.js
 * 🎧 靜心音樂（v3.77.0）—— 老師排一份 YouTube 歌單，讓全班靜下來
 *
 * - 播放器永遠留在 #calm-section 裡：iframe 換位置會重新載入、音樂會斷。老師切到其他功能時，
 *   用 CSS（.calm-float）把整個區塊變成右下角小卡繼續播；手機畫面太小就暫停。
 * - YouTube 規定播放器要看得見、不能擋廣告、上面不能疊東西，所以引導語和時間都放在影片下方。
 * - 定時只算真的在播的時間，最後 10 秒慢慢變小聲再暫停，不響鈴。
 * - 計時器音樂開始播、或安靜挑戰的麥克風打開時（window 事件 classmusic:play），這裡自動暫停。
 * - 歌單與分鐘數跟著 Google 帳號存在 users/{uid}/_meta/calmMusic；音量與播放位置只留在這台電腦。
 *
 * 對外：window.CalmMusic.{ enter, leave, pause, isActive, syncNow }
 */
(function () {
    'use strict';
    const KEY = 'class-manager-calm-music';
    const MAX_ITEMS = 50, MINUTES = [3, 5, 10, 15, 0], FADE_MS = 10000, NEAR_END = 30;
    const DEFAULT_ITEMS = [
        { videoId: 'FS6o3qFimsc', list: '', title: 'Satie《Gymnopédies》鋼琴曲' },
        { videoId: 'gCJIfHrwDdg', list: '', title: '霍格華茲春日圖書館・古典輕音樂' },
        { videoId: '2tduPwBo9uk', list: '', title: '巴哈鋼琴選集' }
    ];
    const GUIDES = ['閉上眼睛，慢慢呼吸', '肩膀放鬆，手輕輕放在腿上', '慢慢吸氣，再慢慢吐氣', '聽聽看，音樂裡有哪些聲音', '心裡想一件今天開心的事'];
    const DONE_TEXT = '靜心時間結束，慢慢張開眼睛', ENDING_TEXT = '音樂快停了，準備張開眼睛';

    // ───────────── 純邏輯（scripts/test-calm-music.cjs 會測） ─────────────
    const idOf = item => (item.list ? 'l:' + item.list : 'v:' + item.videoId);
    /** 本機與雲端來的資料都當成不可信：編號格式不對的丟掉、重複的只留一筆、歌名只留文字。 */
    function cleanItems(list) {
        const seen = new Set(), out = [];
        for (const raw of Array.isArray(list) ? list : []) {
            if (!raw || typeof raw !== 'object') continue;
            const listId = typeof raw.list === 'string' && /^[\w-]{10,64}$/.test(raw.list) ? raw.list : '';
            const videoId = !listId && typeof raw.videoId === 'string' && /^[\w-]{11}$/.test(raw.videoId) ? raw.videoId : '';
            if (!listId && !videoId) continue;
            const item = { videoId, list: listId, title: typeof raw.title === 'string' ? raw.title.slice(0, 120) : '' };
            if (seen.has(idOf(item))) continue;
            seen.add(idOf(item)); out.push(item);
            if (out.length >= MAX_ITEMS) break;
        }
        return out;
    }
    const cleanMinutes = m => (MINUTES.includes(m) ? m : 5);
    const DEFAULT_IDS = new Set(DEFAULT_ITEMS.map(idOf));
    const fresh = volume => ({ items: cleanItems(DEFAULT_ITEMS), minutes: 5, volume, updatedAt: 0, base: 0, owner: '', pos: {}, current: '' });

    /**
     * 把這台和雲端對齊。updatedAt＝這台最後一次自己改；base＝上次對齊時雲端的版本。
     * 兩邊都改過就合併：雲端排前面，再補上這台多出來的歌（預設歌不補，免得老師刪掉的又跑回來）。
     */
    function reconcile(local, remote, uid, now) {
        const next = local.owner && local.owner !== uid ? fresh(local.volume) : Object.assign({}, local);
        next.owner = uid;
        const items = remote && Array.isArray(remote.items) ? cleanItems(remote.items) : null;
        const valid = items && Number.isFinite(remote.updatedAt) && remote.updatedAt > 0 && (items.length > 0 || remote.items.length === 0);
        const dirty = next.updatedAt !== next.base;
        if (!valid) return { state: next, push: next.updatedAt > 0 };
        if (remote.updatedAt === next.base) return { state: next, push: dirty };
        next.base = remote.updatedAt;
        if (!dirty) {
            next.items = items; next.minutes = cleanMinutes(remote.minutes); next.updatedAt = remote.updatedAt;
            return { state: next, push: false };
        }
        next.items = cleanItems(items.concat(next.items.filter(i => !DEFAULT_IDS.has(idOf(i)))));
        next.updatedAt = now;
        return { state: next, push: true };
    }
    /** 從 from 往前或往後找第一個能播的，繞一圈都沒有就回傳 -1。 */
    function nextIndex(ids, from, step, isBad) {
        const n = ids.length, start = from < 0 ? (step > 0 ? -1 : 0) : from;
        for (let k = 1; k <= n; k++) {
            const i = (((start + step * k) % n) + n) % n;
            if (!isBad(ids[i])) return i;
        }
        return -1;
    }
    const clock = ms => { const s = Math.max(0, Math.ceil(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

    // ───────────── 設定 ─────────────
    function load() {
        let raw = null;
        try { raw = JSON.parse(localStorage.getItem(KEY)); } catch (e) { /* 壞掉就從預設開始 */ }
        const out = fresh(50);
        if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) return out;
        const num = v => (Number.isFinite(v) && v > 0 ? v : 0);
        out.items = cleanItems(raw.items);
        out.minutes = cleanMinutes(raw.minutes);
        if (Number.isFinite(raw.volume)) out.volume = Math.max(0, Math.min(100, raw.volume));
        out.updatedAt = num(raw.updatedAt); out.base = num(raw.base);
        out.owner = typeof raw.owner === 'string' ? raw.owner : '';
        out.current = typeof raw.current === 'string' ? raw.current : '';
        for (const item of out.items) {
            const p = raw.pos && raw.pos[idOf(item)];
            if (p && Number.isFinite(p.t)) out.pos[idOf(item)] = { t: num(p.t), i: num(p.i) };
        }
        return out;
    }
    let state = load();
    function save() { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* 空間不足時只影響下次記憶 */ } }
    /** 老師自己改了歌單或分鐘數。 */
    function touch() { state.updatedAt = Math.max(Date.now(), state.updatedAt + 1); save(); queueSync(); }
    const indexOf = id => state.items.findIndex(i => idOf(i) === id);

    // ───────────── 雲端（做法同 timer-bgm.js） ─────────────
    let syncing = null, syncTimer = null, lastSync = 0;
    const fb = () => window.FirebaseConfig;
    function signedUid() { try { return (fb()?.canWriteCloud?.() && fb().getCurrentUserId()) || ''; } catch (e) { return ''; } }
    function within(promise, ms) {
        let timer;
        const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('連線逾時')), ms); });
        return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
    }
    function queueSync() { clearTimeout(syncTimer); if (signedUid()) syncTimer = setTimeout(sync, 800); }
    function sync() {
        if (syncing) return syncing;
        const uid = signedUid(), db = uid && fb().getDb?.();
        if (!db) return Promise.resolve(false);
        const ref = db.collection('users').doc(uid).collection('_meta').doc('calmMusic');
        syncing = (async () => {
            try {
                const snap = await within(ref.get({ source: 'server' }), 15000);
                if (signedUid() !== uid) return false;      // 讀的時候換了帳號
                const result = reconcile(state, snap.exists ? snap.data() : null, uid, Date.now());
                state = result.state; save(); render();
                if (!wanted && loadedId !== state.current) cueCurrent();
                if (result.push) {
                    const at = state.updatedAt;
                    await within(ref.set({ items: state.items, minutes: state.minutes, updatedAt: at }), 15000);
                    if (state.owner === uid) { state.base = at; save(); }
                }
                lastSync = Date.now();
                return true;
            } catch (error) { console.warn('[CalmMusic] 歌單同步失敗，下次開啟會再試', error?.code || error); return false; }
        })().then(ok => {
            syncing = null;
            if (ok && state.updatedAt !== state.base && state.updatedAt > 0) queueSync();   // 同步途中老師又改了
            return ok;
        });
        return syncing;
    }
    function watchAuth(attempt) {
        const config = fb();
        if (!config?.onAuthStateChanged) return;
        if (!config.getDb?.()) { if (attempt < 150) setTimeout(() => watchAuth(attempt + 1), 400); return; }
        config.onAuthStateChanged(() => { if (built) sync(); });
    }

    // ───────────── 播放器 ─────────────
    // wanted：老師現在想要它播；ytState：YouTube 回報的實際狀態；switching：正在換歌，途中的「暫停」不是老師按的
    let player = null, creating = null, wanted = false, ytState = -1, switching = false, loadedId = '', listErrors = 0;
    let session = null, fading = false, fadeFrom = 50, ticker = null, lastTick = 0, lastSaved = 0, blockedTimer = null;
    const bad = new Map();
    const isPlaying = () => ytState === 1 || ytState === 3;
    const quietly = fn => { try { return fn(); } catch (e) { return undefined; } };   // 播放器還沒就緒或剛被移除時會丟錯

    function loadApi() {
        if (window.YT && window.YT.Player) return Promise.resolve();
        return new Promise((resolve, reject) => {
            const previous = window.onYouTubeIframeAPIReady;
            window.onYouTubeIframeAPIReady = () => { quietly(() => previous && previous()); resolve(); };
            const s = document.createElement('script');
            s.src = 'https://www.youtube.com/iframe_api'; s.async = true;
            s.onerror = () => reject(Error('YouTube 播放器載入失敗'));
            document.head.appendChild(s);
        });
    }
    function ensurePlayer() {
        if (player) return Promise.resolve(player);
        if (!creating) creating = createPlayer().then(p => { creating = null; return p; });
        return creating;
    }
    async function createPlayer() {
        const host = $('calmPlayer');
        if (!host) return null;
        const fail = () => { wanted = false; setStatus('連不上 YouTube，請確認網路，或請資訊組檢查學校防火牆', { error: true }); render(); return null; };
        setStatus('播放器載入中…');
        try { await within(loadApi(), 12000); } catch (e) { return fail(); }
        const target = document.createElement('div');
        host.replaceChildren(target);
        let made = null;
        const ready = new Promise(resolve => {
            made = new window.YT.Player(target, {
                host: 'https://www.youtube-nocookie.com', width: '100%', height: '100%',
                playerVars: { rel: 0, playsinline: 1, controls: 1, origin: location.origin },
                events: { onReady: resolve, onStateChange: e => onState(e.data), onError: e => onError(e.data) }
            });
        });
        try { await within(ready, 15000); }
        catch (e) { quietly(() => made.destroy()); host.replaceChildren(); return fail(); }
        player = made;
        quietly(() => player.setVolume(state.volume));
        setStatus('');
        return player;
    }
    function currentItem() { return state.items[indexOf(state.current)] || state.items[0] || null; }
    /** 把一首歌交給播放器：autoplay 為否時只準備好，等老師按播放。 */
    function loadItem(item, autoplay) {
        const id = idOf(item), pos = state.pos[id] || { t: 0, i: 0 };
        state.current = id; loadedId = id; switching = true; listErrors = 0; save();
        quietly(() => {
            if (item.list) {
                const arg = { list: item.list, listType: 'playlist', index: pos.i || 0, startSeconds: pos.t || 0 };
                if (autoplay) player.loadPlaylist(arg); else player.cuePlaylist(arg);
            } else {
                const arg = { videoId: item.videoId, startSeconds: pos.t || 0 };
                if (autoplay) player.loadVideoById(arg); else player.cueVideoById(arg);
            }
        });
        render();
    }
    function cueCurrent() {
        const item = currentItem();
        if (item && player && !wanted && !isPlaying()) loadItem(item, false);
    }
    function playItem(item) {
        if (isPlaying()) savePosition();
        wanted = true; state.current = idOf(item);
        render();
        ensurePlayer().then(p => {
            if (!p || !wanted || state.current !== idOf(item)) return;
            loadItem(item, true); watchBlocked();
        });
    }
    function resume() {
        const item = currentItem();
        if (!item) { setStatus('歌單是空的，先貼一個 YouTube 網址加入吧', { error: true }); return; }
        const id = idOf(item);
        endFade();
        if (player && loadedId === id && !bad.has(id)) { wanted = true; quietly(() => player.playVideo()); watchBlocked(); render(); return; }
        bad.delete(id);
        playItem(item);
    }
    function pause(reason) {
        wanted = false; clearTimeout(blockedTimer);
        quietly(() => player && player.pauseVideo());
        if (reason) { setFloat(false); setStatus(reason); }
        render();
    }
    const toggle = () => { if (wanted || isPlaying()) pause(); else resume(); };
    function step(direction) {
        const item = currentItem(), pl = item && item.list && loadedId === idOf(item) ? playlistSpot() : null;
        if (pl && pl.i + direction >= 0 && pl.i + direction < pl.n) {
            wanted = true;
            quietly(() => (direction > 0 ? player.nextVideo() : player.previousVideo()));
            return;
        }
        const i = nextIndex(state.items.map(idOf), indexOf(state.current), direction, id => bad.has(id));
        if (i >= 0) playItem(state.items[i]);
    }
    /** 8 秒還沒出聲：多半是 YouTube 在播廣告（狀態停在 -1，和被擋分不出來），也可能是瀏覽器擋自動播放（常見於 iPad）。 */
    function watchBlocked() {
        clearTimeout(blockedTimer);
        blockedTimer = setTimeout(() => { if (wanted && !isPlaying()) setStatus('可能正在播廣告，播完音樂就會開始；如果畫面一直是黑的，請直接按影片中間的播放鍵（擋廣告的外掛也會讓畫面先黑幾秒）'); }, 8000);
    }
    function playlistSpot() {
        const list = quietly(() => player.getPlaylist()) || [], i = quietly(() => player.getPlaylistIndex());
        return { n: list.length, i: Number.isFinite(i) ? i : 0 };
    }

    function onState(s) {
        ytState = s;
        if (s === 1) {
            switching = false; wanted = true; listErrors = 0; clearTimeout(blockedTimer); bad.delete(loadedId);
            if (!session || session.done) { endFade(); session = { left: state.minutes ? state.minutes * 60000 : Infinity, done: false }; }
            startTicker(); rememberTitle(); setStatus('');
            window.dispatchEvent(new CustomEvent('classmusic:play', { detail: { from: 'calm' } }));
        } else if (s === 2 && !switching) {
            wanted = false; savePosition(); stopTicker();
            if (fading && session && !session.done) { session = null; endFade(); }   // 淡出到一半按暫停：下次重新計時
        } else if (s === 0) {
            onEnded(); return;
        } else if (s === 5) switching = false;
        render();
    }
    function onEnded() {
        const at = indexOf(loadedId), item = state.items[at];
        if (item && item.list) { const pl = playlistSpot(); if (pl.i + 1 < pl.n) return; }   // 清單裡的下一首 YouTube 會自己接
        delete state.pos[loadedId];
        const i = nextIndex(state.items.map(idOf), at, 1, id => bad.has(id));
        ytState = -1;
        if (i < 0 || !wanted) { wanted = false; stopTicker(); render(); return; }
        playItem(state.items[i]);
    }
    function onError(code) {
        const at = indexOf(loadedId), item = state.items[at];
        ytState = -1; switching = false;
        if (item && item.list && wanted) { const pl = playlistSpot(); if (pl.i + 1 < pl.n && ++listErrors < 5) { quietly(() => player.nextVideo()); return; } }
        bad.set(loadedId, code === 101 || code === 150 ? '作者不允許在其他網站播放' : code === 100 ? '影片已刪除或設為私人' : '目前無法播放');
        const name = item ? item.title || '這首' : '這首';
        if (!wanted) { setStatus(`「${name}」不能播：${bad.get(loadedId)}`, { error: true }); render(); return; }
        const i = nextIndex(state.items.map(idOf), at, 1, id => bad.has(id));
        if (i < 0) {
            wanted = false; stopTicker(); setFloat(false);
            setStatus('歌單裡的影片現在都不能播，請換別的影片，或確認網路', { error: true }); render(); return;
        }
        playItem(state.items[i]);
        setStatus(`「${name}」不能播，已換下一首`);
    }
    function rememberTitle() {
        const item = state.items[indexOf(loadedId)];
        if (!item || item.title || item.list) return;
        const title = quietly(() => player.getVideoData().title);
        if (title) { item.title = String(title).slice(0, 120); touch(); }
    }
    function savePosition() {
        const item = state.items[indexOf(loadedId)];
        if (!item || switching || !player) return;
        const t = quietly(() => player.getCurrentTime()), d = quietly(() => player.getDuration());
        if (!(d > 0) || !Number.isFinite(t)) return;     // 直播沒有長度，不記位置
        state.pos[loadedId] = { t: t < 5 || t > d - NEAR_END ? 0 : Math.round(t), i: item.list ? playlistSpot().i : 0 };
        lastSaved = Date.now(); save();
    }

    // ───────────── 定時與淡出 ─────────────
    function startTicker() {
        if (ticker) return;
        lastTick = lastSaved = Date.now();
        ticker = setInterval(tick, 500);
        quietly(() => window.ScreenAwake && window.ScreenAwake.hold('calm'));
    }
    function stopTicker() {
        if (!ticker) return;
        clearInterval(ticker); ticker = null;
        quietly(() => window.ScreenAwake && window.ScreenAwake.drop('calm'));
    }
    function endFade() {
        if (!fading) return;
        fading = false;
        quietly(() => player.setVolume(fadeFrom));
    }
    function tick() {
        const now = Date.now(), dt = Math.max(0, Math.min(65000, now - lastTick));   // 電腦睡眠喚醒後不會一次把時間跳完；系統時間被往回校正也不會多出時間
        lastTick = now;
        if (ytState === 1 && session && !session.done) {
            session.left -= dt;
            if (session.left <= FADE_MS) {
                if (!fading) { fading = true; const v = quietly(() => player.getVolume()); fadeFrom = Number.isFinite(v) ? v : state.volume; }
                quietly(() => player.setVolume(Math.round(fadeFrom * Math.max(0, session.left) / FADE_MS)));
            }
            if (session.left <= 0) { finish(); return; }
            if (now - lastSaved > 10000) savePosition();
        }
        renderTime();
        placeFloat();
    }
    function finish() {
        const wasFloating = floating;
        session.done = true;
        pause();
        setTimeout(() => { if (!isPlaying()) endFade(); }, 800);        // 等真的停了再把音量調回來，免得最後漏出一聲
        setFloat(false);
        setStatus('靜心時間結束，下次會從這裡接著播');
        if (wasFloating) quietly(() => window.NotificationSystem.info('🎧 靜心時間結束，音樂已停止'));
        render();
    }
    function setMinutes(m) {
        state.minutes = m;
        endFade();
        session = isPlaying() ? { left: m ? m * 60000 : Infinity, done: false } : null;
        touch(); render();
    }
    function setVolume(v) {
        state.volume = v; save();
        if (fading) fadeFrom = v; else quietly(() => player && player.setVolume(v));
        const text = $('calmVolumeText'); if (text) text.textContent = v;
    }

    // ───────────── 右下角小播放器 ─────────────
    let floating = false, onLeft = false, topLayer = false, pausedByFullscreen = false;
    // 寬或高不夠時，200px 高的播放器會蓋住大半個畫面
    const roomy = window.matchMedia ? window.matchMedia('(min-width: 768px) and (min-height: 480px)') : { matches: false };
    const PROJECTIONS = '#timerFullscreenModal, #clock-modal, #examFullscreenModal, #cb-fs, .gp-proj, .lt-proj, .nb-proj, .ds-stage.ds-fs, .qc-stage.qc-fs';
    function setFloat(on) {
        const section = $('calm-section');
        if (!section) return;
        floating = on;
        section.classList.toggle('calm-float', on);
        if (!on) { pausedByFullscreen = false; section.style.bottom = ''; }
        syncLayer();
        if (on) placeFloat();
    }
    const visible = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
    /** 避開角落原有的按鈕；有大字投影開著時疊到它上面，平常不蓋住對話框。 */
    function placeFloat() {
        if (!floating) return;
        const section = $('calm-section');
        section.classList.toggle('calm-left', onLeft);
        section.classList.toggle('calm-raise', Array.from(document.querySelectorAll(PROJECTIONS)).some(visible));
        const clear = window.TimerBgm?.cornerClearance;
        section.style.bottom = (clear ? clear(section, onLeft) : 84) + 'px';
    }
    /** 別的功能進入瀏覽器全螢幕時，只有「最上層」的元素看得到：用 popover 疊上去，不支援就先暫停。 */
    function syncLayer() {
        const section = $('calm-section'), full = document.fullscreenElement || document.webkitFullscreenElement;
        const covered = floating && !!full && !full.contains(section);
        if (topLayer) { quietly(() => section.hidePopover()); section.removeAttribute('popover'); topLayer = false; }
        if (covered && typeof section.showPopover === 'function') {
            section.setAttribute('popover', 'manual');
            try { section.showPopover(); topLayer = true; } catch (e) { section.removeAttribute('popover'); }
        }
        if (covered && !topLayer && isPlaying()) { pausedByFullscreen = true; pause(); }
        else if (!covered && pausedByFullscreen) { pausedByFullscreen = false; if (floating) resume(); }
    }

    // ───────────── 全螢幕靜心 ─────────────
    let fullscreen = false;
    function enterFullscreen() {
        const stage = $('calmStage');
        fullscreen = true; stage.classList.add('calm-fs');
        quietly(() => { const p = stage.requestFullscreen && stage.requestFullscreen(); if (p && p.catch) p.catch(() => { /* 被拒絕時仍以滿版顯示 */ }); });
        render();
    }
    function exitFullscreen() {
        if (!fullscreen) return;
        fullscreen = false; $('calmStage').classList.remove('calm-fs');
        quietly(() => { if (document.fullscreenElement) document.exitFullscreen(); });
        render();
    }

    // ───────────── 歌單操作 ─────────────
    /** 先問 YouTube 有沒有這部、准不准放在別的網站，順便拿歌名；問不到（斷線）就先加入，播的時候再說。 */
    async function lookup(item) {
        const page = item.list ? 'https://www.youtube.com/playlist?list=' + item.list : 'https://www.youtube.com/watch?v=' + item.videoId;
        try {
            const r = await within(fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(page)), 8000);
            if (r.status === 401 || r.status === 403) return { error: '這部影片的作者不允許在其他網站播放，請換一部' };
            if (r.status === 400 || r.status === 404) return { error: '找不到這部影片，可能已刪除或設為私人' };
            return { title: r.ok ? String((await r.json()).title || '') : '' };
        } catch (e) { return { title: '' }; }
    }
    let adding = false;
    async function addFromInput() {
        const input = $('calmUrl'), parsed = window.TimerBgm?.parseYouTube?.(input.value);
        if (!parsed) { setStatus('看不懂這個網址，請貼上 YouTube 影片或播放清單的網址', { error: true }); return; }
        const ok = await add(parsed.videoId ? { videoId: parsed.videoId, list: '' } : { videoId: '', list: parsed.list });
        if (!ok) return;
        input.value = '';
        if (parsed.videoId && parsed.list) {
            const single = 'v:' + parsed.videoId;
            setStatus('已加入這一首，這個網址還帶著一份播放清單', { action: ['改加整份清單', async () => {
                if (!await add({ videoId: '', list: parsed.list })) return;
                const i = indexOf(single);
                if (i >= 0 && !(loadedId === single && wanted)) { state.items.splice(i, 1); touch(); render(); }
            }] });
        }
    }
    async function add(item) {
        if (adding) return false;
        if (indexOf(idOf(item)) >= 0) { setStatus('這首已經在歌單裡了', { error: true }); return false; }
        if (state.items.length >= MAX_ITEMS) { setStatus(`歌單最多 ${MAX_ITEMS} 首，請先刪掉幾首`, { error: true }); return false; }
        adding = true; $('calmAdd').disabled = true; setStatus('查歌名中…');
        const info = await lookup(item);
        adding = false; $('calmAdd').disabled = false;
        if (info.error) { setStatus(info.error, { error: true }); return false; }
        const clean = cleanItems([Object.assign({}, item, { title: info.title || (item.list ? 'YouTube 播放清單' : '') })])[0];
        if (!clean || indexOf(idOf(clean)) >= 0) { setStatus(clean ? '這首已經在歌單裡了' : '這個網址不能用，請換一個', { error: true }); return false; }
        state.items.push(clean);
        touch(); render(); setStatus('已加入歌單');
        if (state.items.length === 1) cueCurrent();
        return true;
    }
    function move(id, by) {
        const i = indexOf(id), j = i + by;
        if (i < 0 || j < 0 || j >= state.items.length) return;
        const item = state.items.splice(i, 1)[0];
        state.items.splice(j, 0, item);
        touch(); render();
    }
    function remove(id) {
        const i = indexOf(id);
        if (i < 0) return;
        const item = state.items[i], active = loadedId === id && (wanted || isPlaying()), wasCurrent = state.current === id;
        if (active) savePosition();
        state.items.splice(i, 1);
        if (wasCurrent) {
            const next = state.items.length ? nextIndex(state.items.map(idOf), i - 1, 1, x => bad.has(x)) : -1;
            state.current = next >= 0 ? idOf(state.items[next]) : '';
            if (active) { if (next >= 0) playItem(state.items[next]); else pause(); } else cueCurrent();
        }
        touch(); render();
        setStatus(`已刪除「${item.title || '這首'}」`, { action: ['復原', () => {
            if (indexOf(id) >= 0) return;
            state.items.splice(Math.min(i, state.items.length), 0, item);
            touch(); render(); setStatus('已放回歌單');
        }] });
    }
    function restoreDefaults() {
        state.items = cleanItems(state.items.concat(DEFAULT_ITEMS));
        touch(); render(); setStatus('已放回預設歌曲'); cueCurrent();
    }

    // ───────────── 畫面 ─────────────
    let built = false, volumeLocked = false;
    const $ = id => document.getElementById(id);
    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }
    function setStatus(text, options) {
        const box = $('calmStatusText'), button = $('calmStatusAction');
        if (!box) return;
        box.textContent = text;
        $('calmStatus').classList.toggle('is-error', !!(options && options.error));
        const action = options && options.action;
        button.hidden = !action; button.textContent = action ? action[0] : ''; statusAction = action ? action[1] : null;
    }
    let statusAction = null;

    function build() {
        const root = $('calm-root');
        if (built || !root) return;
        built = true;
        root.innerHTML = `
            <div class="calm-page calm-head">
                <h2 class="calm-h2"><span aria-hidden="true">🎧</span>靜心音樂</h2>
                <button type="button" id="calmFullscreen" class="calm-btn calm-main">⛶ 全螢幕靜心</button>
            </div>
            <div class="calm-layout">
                <div id="calmStage" class="calm-stage">
                    <div class="calm-frame"><div id="calmPlayer"></div></div>
                    <div class="calm-float-only calm-mini">
                        <p id="calmMiniTitle" class="calm-mini-title"></p>
                        <div class="calm-mini-row">
                            <button type="button" id="calmMiniToggle" class="calm-btn calm-main"></button>
                            <button type="button" id="calmMiniNext" class="calm-btn" aria-label="下一首" title="下一首">⏭</button>
                            <span id="calmMiniTime" class="calm-mini-time"></span>
                            <button type="button" id="calmMiniBack" class="calm-btn" title="回到靜心音樂">歌單</button>
                            <button type="button" id="calmMiniSide" class="calm-btn" aria-label="換到另一邊" title="換到另一邊">⇆</button>
                            <button type="button" id="calmMiniClose" class="calm-btn" aria-label="停止並關閉" title="停止並關閉">✕</button>
                        </div>
                    </div>
                    <div class="calm-below">
                        <p id="calmTime" class="calm-time" role="timer"></p>
                        <p id="calmGuide" class="calm-guide"></p>
                        <p id="calmNow" class="calm-now"></p>
                        <div class="calm-controls">
                            <button type="button" id="calmPrev" class="calm-btn" aria-label="上一首" title="上一首">⏮</button>
                            <button type="button" id="calmToggle" class="calm-btn calm-main calm-play"></button>
                            <button type="button" id="calmNext" class="calm-btn" aria-label="下一首" title="下一首">⏭</button>
                            <label id="calmVolumeRow" class="calm-volume"><span aria-hidden="true">🔊</span><span class="calm-sr">音量</span>
                                <input type="range" id="calmVolume" min="0" max="100" step="5"><output id="calmVolumeText"></output></label>
                            <p id="calmVolumeNote" class="calm-volume-note" hidden>🔊 音量請按機身側邊的音量鍵</p>
                            <button type="button" id="calmExit" class="calm-btn">離開全螢幕</button>
                        </div>
                    </div>
                    <div class="calm-page calm-minutes" role="group" aria-label="播多久">
                        <span>播多久</span>
                        ${MINUTES.map(m => `<button type="button" id="calmMin${m}" class="calm-btn">${m ? m + ' 分鐘' : '一直播'}</button>`).join('')}
                    </div>
                </div>
                <div class="calm-page calm-side">
                    <h3 class="calm-h3">我的歌單</h3>
                    <div class="calm-add">
                        <label class="calm-sr" for="calmUrl">YouTube 網址</label>
                        <input type="url" id="calmUrl" inputmode="url" autocomplete="off" placeholder="貼上 YouTube 影片或播放清單網址">
                        <button type="button" id="calmAdd" class="calm-btn calm-main">加入</button>
                    </div>
                    <div id="calmStatus" class="calm-status" role="status" aria-live="polite"><span id="calmStatusText"></span><button type="button" id="calmStatusAction" class="calm-link" hidden></button></div>
                    <ol id="calmList" class="calm-list"></ol>
                    <div id="calmEmpty" class="calm-empty" hidden><p>歌單是空的，貼上網址加入第一首，或放回預設歌曲</p><button type="button" id="calmRestore" class="calm-btn">放回預設歌曲</button></div>
                    <p class="calm-hint"><span id="calmFadeHint">時間到會慢慢變小聲再停</span>，下次從停的地方接著播 ・ 切到其他功能時，電腦會縮到角落繼續播，手機會先暫停 ・ YouTube 可能插播廣告，建議先播一下，沒廣告再請學生閉眼 ・ 登入 Google 後，歌單換電腦也在</p>
                </div>
            </div>`;
        const on = (id, fn) => $(id).addEventListener('click', fn);
        on('calmFullscreen', enterFullscreen); on('calmExit', exitFullscreen);
        on('calmToggle', toggle); on('calmMiniToggle', toggle);
        on('calmPrev', () => step(-1)); on('calmNext', () => step(1)); on('calmMiniNext', () => step(1));
        on('calmMiniBack', () => window.showSection('calm'));
        on('calmMiniSide', () => { onLeft = !onLeft; placeFloat(); });
        on('calmMiniClose', () => { pause(); setFloat(false); });
        on('calmAdd', addFromInput); on('calmRestore', restoreDefaults);
        on('calmStatusAction', () => { const run = statusAction; setStatus(''); if (run) run(); });
        MINUTES.forEach(m => on('calmMin' + m, () => setMinutes(m)));
        $('calmUrl').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addFromInput(); } });
        const volume = $('calmVolume');
        volume.value = state.volume; $('calmVolumeText').textContent = state.volume;
        volume.addEventListener('input', () => setVolume(Number(volume.value)));
        // iPhone／iPad 不讓網頁調音量：收起沒作用的滑桿，淡出也改用文字提醒
        Promise.resolve(window.TimerBgm?.volumeLocked?.()).then(locked => {
            if (!locked) return;
            volumeLocked = true;
            $('calmVolumeRow').hidden = true; $('calmVolumeNote').hidden = false;
            $('calmFadeHint').textContent = '時間到音樂會直接停（iPhone、iPad 不讓網頁調音量），全螢幕靜心會在最後 10 秒先用文字提醒';
        });
        render();
    }
    function render() {
        if (!built) return;
        const active = wanted || isPlaying(), item = currentItem(), title = item ? item.title || 'YouTube 影片' : '';
        const loading = wanted && ytState !== 1;     // 已經按了播放，YouTube 還沒真的出聲（畫面會是黑的）
        $('calmToggle').textContent = active ? '⏸ 暫停' : '▶ 開始靜心';
        $('calmMiniToggle').textContent = active ? '⏸' : '▶';
        $('calmMiniToggle').setAttribute('aria-label', active ? '暫停' : '繼續播放');
        $('calmNow').textContent = title ? (loading ? '⏳ 載入中：' : '🎵 ') + title : '';
        $('calmMiniTitle').textContent = title ? (loading ? '⏳ 載入中：' : '🎧 ') + title : '🎧 靜心音樂';
        MINUTES.forEach(m => { const b = $('calmMin' + m), sel = m === state.minutes; b.classList.toggle('is-on', sel); b.setAttribute('aria-pressed', String(sel)); });
        $('calmEmpty').hidden = state.items.length > 0;
        renderList(active, loading); renderTime();
    }
    function renderList(active, loading) {
        const list = $('calmList'), focused = document.activeElement && document.activeElement.dataset, key = focused && focused.act ? focused.act + focused.id : '';
        let refocus = null;
        const button = (act, id, text, label, fn) => {
            const b = el('button', 'calm-icon', text);
            b.type = 'button'; b.dataset.act = act; b.dataset.id = id; b.title = label; b.setAttribute('aria-label', label);
            b.addEventListener('click', fn);
            if (act + id === key) refocus = b;
            return b;
        };
        const currentId = currentItem() ? idOf(currentItem()) : '';
        list.replaceChildren(...state.items.map((item, i) => {
            const id = idOf(item), li = el('li', 'calm-item'), name = item.title || 'YouTube 影片';
            li.classList.toggle('is-current', id === currentId);
            const play = button('play', id, '', `播放 ${name}`, () => { bad.delete(id); if (id === loadedId && !active) resume(); else if (id !== loadedId || !active) playItem(item); });
            play.className = 'calm-pick';
            if (item.videoId) {
                const img = el('img', 'calm-thumb');
                img.src = `https://i.ytimg.com/vi/${item.videoId}/default.jpg`; img.alt = ''; img.loading = 'lazy'; img.width = 80; img.height = 60;
                img.addEventListener('error', () => { img.style.visibility = 'hidden'; });
                play.append(img);
            } else play.append(el('span', 'calm-thumb calm-thumb-list', '📃'));
            const text = el('span', 'calm-pick-text');
            text.append(el('span', 'calm-name', name));
            if (bad.has(id)) text.append(el('span', 'calm-tag is-bad', `⚠️ 不能播：${bad.get(id)}`));
            else if (id === currentId) text.append(el('span', 'calm-tag', loading ? '⏳ 載入中' : active ? '▶ 播放中' : '準備播放'));
            play.append(text);
            const up = button('up', id, '↑', `把 ${name} 往上移`, () => move(id, -1)), down = button('down', id, '↓', `把 ${name} 往下移`, () => move(id, 1));
            up.disabled = i === 0; down.disabled = i === state.items.length - 1;
            li.append(play, up, down, button('remove', id, '🗑', `刪除 ${name}`, () => remove(id)));
            return li;
        }));
        if (refocus) refocus.focus();
    }
    function renderTime() {
        if (!built) return;
        const done = !!(session && session.done), left = session && !done ? session.left : state.minutes ? state.minutes * 60000 : Infinity;
        const text = done ? '0:00' : left === Infinity ? '' : clock(left);
        $('calmTime').textContent = text; $('calmTime').hidden = !text;
        $('calmMiniTime').textContent = text;
        const ending = volumeLocked && !!session && isPlaying() && left <= FADE_MS;
        $('calmGuide').textContent = done ? DONE_TEXT : ending ? ENDING_TEXT : GUIDES[Math.floor(Date.now() / 20000) % GUIDES.length];
    }

    // ───────────── 對外 ─────────────
    const api = {
        /** 進到靜心音樂頁。 */
        enter() {
            build(); setFloat(false); render();
            ensurePlayer().then(p => { if (p && !loadedId) cueCurrent(); });
            if (Date.now() - lastSync > 600000) sync();
        },
        /** 切到其他功能。 */
        leave() {
            exitFullscreen();
            if (floating || !(wanted || isPlaying())) return;
            if (roomy.matches) setFloat(true);
            else pause('切到其他功能時先暫停了，按「開始靜心」就會接著播');
        },
        pause,
        /** 有設定時間的靜心正在進行：這時不要自動重新載入頁面。「一直播」不算，免得整天擋住重要更新。 */
        isActive: () => isPlaying() && (fullscreen || !!(session && !session.done && session.left !== Infinity)),
        syncNow: sync,
        _test: { DEFAULT_ITEMS, idOf, cleanItems, reconcile, nextIndex }
    };
    window.CalmMusic = api;

    window.addEventListener('classmusic:play', e => {
        const from = e.detail && e.detail.from;
        if (from === 'calm' || !(wanted || isPlaying())) return;
        pause(from === 'quiet' ? '安靜挑戰打開了麥克風，音樂先暫停' : '計時器的音樂開始播了，靜心音樂先暫停');
    });
    window.addEventListener('pagehide', () => { if (isPlaying()) savePosition(); });
    // 同一台開兩個分頁：另一頁改了歌單，這一頁跟著換，不拿舊的蓋回去
    window.addEventListener('storage', e => { if (e.key === KEY && e.newValue) { const volume = state.volume; state = load(); state.volume = volume; render(); } });
    const onFullscreenChange = () => {
        if (fullscreen && !document.fullscreenElement) exitFullscreen();
        syncLayer(); placeFloat();
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && fullscreen && !document.fullscreenElement) exitFullscreen(); });
    quietly(() => roomy.addEventListener('change', () => { if (floating && !roomy.matches) pause('畫面變小了，音樂先暫停'); }));
    watchAuth(0);
})();
