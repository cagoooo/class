// 靜心音樂專區（v3.77.0）：歌單整理、雲端合併、定時淡出、失效影片跳過、和計時器音樂／麥克風互斥
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');

const KEY = 'class-manager-calm-music', PATH = 'users/t1/_meta/calmMusic';
const A = 'dQw4w9WgXcQ', B = '9bZkp7q19f0', C = 'aaaaaaaaaa1', LIST = 'PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG';
const DEFAULT_IDS = ['v:FS6o3qFimsc', 'v:gCJIfHrwDdg', 'v:2tduPwBo9uk'];
const video = (videoId, title) => ({ videoId, list: '', title: title || videoId });
const plain = x => JSON.parse(JSON.stringify(x));

function fakeFirebase(uid, cloud, signedIn = true) {
    const st = { signedIn, uid, gets: 0, sets: [], callbacks: [], beforeGet: null };
    const ref = path => ({
        get: async () => { st.gets++; if (st.beforeGet) await st.beforeGet(); return { exists: cloud.has(path), data: () => plain(cloud.get(path)) }; },
        set: async obj => { st.sets.push([path, plain(obj)]); cloud.set(path, plain(obj)); }
    });
    const db = { collection: a => ({ doc: b => ({ collection: c => ({ doc: d => ref(`${a}/${b}/${c}/${d}`) }) }) }) };
    st.config = { canWriteCloud: () => st.signedIn, getCurrentUserId: () => st.uid, getDb: () => db, onAuthStateChanged: cb => st.callbacks.push(cb) };
    return st;
}

function makeEnv({ saved, firebase, wide = true, oembed, broken = [], popover = true, volumeLocked = false } = {}) {
    const store = new Map(saved === undefined ? [] : [[KEY, typeof saved === 'string' ? saved : JSON.stringify(saved)]]);
    const byId = new Map(), winL = {}, docL = {}, intervals = new Map(), calls = [], toasts = [];
    let clock = 1000000, nextInterval = 1, mediaListener = null;
    class El {
        constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.dataset = {}; this.listeners = {}; this.style = {}; this.hidden = false; this.disabled = false; this.value = ''; this.textContent = ''; const set = new Set(); this.classList = { contains: c => set.has(c), add: c => set.add(c), remove: c => set.delete(c), toggle: (c, on) => { const v = on === undefined ? !set.has(c) : !!on; if (v) set.add(c); else set.delete(c); return v; } }; }
        set id(v) { this._id = v; byId.set(v, this); } get id() { return this._id; }
        set innerHTML(html) { this._html = html; for (const m of html.matchAll(/id="([^"]+)"/g)) { const e = new El('x'); e.id = m[1]; } }
        get innerHTML() { return this._html || ''; }
        addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
        append(...c) { this.children.push(...c); } appendChild(c) { this.children.push(c); return c; }
        replaceChildren(...c) { this.children = c; }
        setAttribute(k, v) { this.attrs[k] = v; } removeAttribute(k) { delete this.attrs[k]; } getAttribute(k) { return this.attrs[k] === undefined ? null : this.attrs[k]; }
        contains(o) { return o === this; } focus() {} remove() {} getClientRects() { return [1]; }
        click() { (this.listeners.click || []).forEach(f => f({ target: this, preventDefault() {} })); }
        find(fn) { for (const c of this.children) { if (!(c instanceof El)) continue; if (fn(c)) return c; const d = c.find(fn); if (d) return d; } return null; }
    }
    if (popover) { El.prototype.showPopover = function () { calls.push(['showPopover']); }; El.prototype.hidePopover = function () { calls.push(['hidePopover']); }; }
    for (const id of ['calm-section', 'calm-root']) new El('div').id = id;
    byId.get('calm-section').classList.add('hidden');
    let player = null;
    class FakePlayer {
        constructor(target, opts) { player = this; this.ev = opts.events; this.volume = 100; this.time = 0; this.duration = 3600; this.playlist = null; this.index = -1; this.state = -1; calls.push(['create']); setTimeout(() => this.ev.onReady({}), 0); }
        emit(s) { this.state = s; this.ev.onStateChange({ data: s }); }
        start(id) { if (broken.includes(id)) { this.ev.onError({ data: 150 }); return; } this.emit(-1); this.emit(3); this.emit(1); }
        loadVideoById(o) { calls.push(['load', o.videoId, o.startSeconds]); this.playlist = null; this.time = o.startSeconds || 0; this.id = o.videoId; this.start(o.videoId); }
        cueVideoById(o) { calls.push(['cue', o.videoId, o.startSeconds]); this.playlist = null; this.id = o.videoId; this.time = o.startSeconds || 0; if (broken.includes(o.videoId)) this.ev.onError({ data: 150 }); else this.emit(5); }
        loadPlaylist(o) { calls.push(['loadList', o.list, o.index, o.startSeconds]); this.playlist = ['p1', 'p2']; this.index = o.index || 0; this.time = o.startSeconds || 0; this.id = o.list; this.start(o.list); }
        cuePlaylist(o) { calls.push(['cueList', o.list]); this.playlist = ['p1', 'p2']; this.index = 0; this.emit(5); }
        nextVideo() { calls.push(['nextVideo']); this.index++; this.time = 0; this.emit(1); } previousVideo() { calls.push(['previousVideo']); this.index--; this.emit(1); }
        playVideo() { calls.push(['play']); this.emit(1); } pauseVideo() { calls.push(['pause']); if (this.state === 1 || this.state === 3) this.emit(2); }
        setVolume(v) { this.volume = v; } getVolume() { return this.volume; }
        getCurrentTime() { return this.time; } getDuration() { return this.duration; } getPlaylist() { return this.playlist; } getPlaylistIndex() { return this.index; }
        getVideoData() { return { title: '播放器給的歌名' }; } destroy() { calls.push(['destroy']); }
    }
    const document = {
        readyState: 'complete', fullscreenElement: null, head: new El('head'), body: new El('body'), activeElement: null,
        getElementById: id => byId.get(id) || null, createElement: tag => new El(tag),
        querySelectorAll: () => [], querySelector: () => null,
        addEventListener: (t, fn) => { (docL[t] = docL[t] || []).push(fn); }
    };
    class FakeDate extends Date { static now() { return clock; } }
    // 5 秒以上的計時器不真的等，由 fireSlow() 觸發
    const slow = new Map(); let slowId = 0;
    const later = (fn, ms, ...rest) => { if (!(ms >= 5000)) return setTimeout(fn, ms, ...rest); const id = 'slow' + (++slowId); slow.set(id, fn); return id; };
    const cancel = id => { if (!slow.delete(id)) clearTimeout(id); };
    const ctx = {
        setTimeout: later, clearTimeout: cancel,
        console: { ...console, warn() {} }, URL, JSON, Math, Number, Promise, Date: FakeDate, Error, Map, Set,
        encodeURIComponent, location: { origin: 'https://example.test' }, document, innerWidth: wide ? 1280 : 390, innerHeight: 800,
        localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) },
        matchMedia: () => ({ get matches() { return wide; }, addEventListener: (_, fn) => { mediaListener = fn; } }),
        addEventListener: (t, fn) => { (winL[t] = winL[t] || []).push(fn); },
        dispatchEvent: e => { (winL[e.type] || []).forEach(f => f(e)); return true; },
        CustomEvent: class { constructor(type, o) { this.type = type; this.detail = o && o.detail; } },
        setInterval: fn => { intervals.set(nextInterval, fn); return nextInterval++; }, clearInterval: id => { intervals.delete(id); },
        fetch: async url => (oembed || (() => ({ status: 200, title: '查到的歌名' })))(decodeURIComponent(url)),
        NotificationSystem: { info: t => toasts.push(t) },
        ScreenAwake: { hold: r => calls.push(['hold', r]), drop: r => calls.push(['drop', r]) },
        YT: { Player: FakePlayer, PlayerState: { PLAYING: 1, PAUSED: 2, BUFFERING: 3, ENDED: 0, CUED: 5 } }
    };
    const rawFetch = ctx.fetch;
    ctx.fetch = async url => { const r = await rawFetch(url); if (r instanceof Error) throw r; return { ok: r.status === 200, status: r.status, json: async () => ({ title: r.title }) }; };
    if (firebase) ctx.FirebaseConfig = firebase.config;
    ctx.window = ctx;
    vm.createContext(ctx);
    // 網址解析與計時器共用，直接拿正本
    const parse = fs.readFileSync('js/timer-bgm.js', 'utf8').match(/function parseYouTube\(input\) \{[\s\S]*?\n {4}\}/)[0];
    vm.runInContext(`window.TimerBgm = { parseYouTube: ${parse}, volumeLocked: async () => ${volumeLocked} };`, ctx);
    vm.runInContext(fs.readFileSync('js/calm-music.js', 'utf8'), ctx);
    const env = {
        ctx, store, calls, toasts, byId, document, CM: ctx.CalmMusic,
        section: byId.get('calm-section'),
        player: () => player,
        saved: () => JSON.parse(store.get(KEY)),
        ids: () => env.saved().items.map(i => (i.list ? 'l:' + i.list : 'v:' + i.videoId)),
        settle: () => new Promise(r => setTimeout(r, 8)),
        fireSlow: () => { const due = [...slow.values()]; slow.clear(); due.forEach(f => f()); },
        // 時間往前走：每半秒跑一次畫面更新
        pass: ms => { for (let t = 0; t < ms; t += 500) { clock += 500; if (player && player.state === 1) player.time += 0.5; [...intervals.values()].forEach(f => f()); } },
        enter: async () => { byId.get('calm-section').classList.remove('hidden'); env.CM.enter(); await env.settle(); },
        leave: () => { byId.get('calm-section').classList.add('hidden'); env.CM.leave(); },
        press: id => byId.get(id).click(),
        status: () => byId.get('calmStatusText').textContent,
        fireDoc: t => (docL[t] || []).forEach(f => f({ type: t })),
        music: from => ctx.dispatchEvent(new ctx.CustomEvent('classmusic:play', { detail: { from } })),
        setWide: v => { wide = v; if (mediaListener) mediaListener(); },
        row: i => byId.get('calmList').children[i],
        act: (i, name) => byId.get('calmList').children[i].find(e => e.dataset.act === name).click(),
        add: async url => { byId.get('calmUrl').value = url; byId.get('calmAdd').click(); await env.settle(); }
    };
    return env;
}
const state = extra => ({ items: [video(A, '歌 A'), video(B, '歌 B')], minutes: 5, volume: 40, updatedAt: 0, base: 0, owner: '', pos: {}, current: '', ...extra });

let passed = 0;
async function test(name, fn) { await fn(); console.log('PASS', name); passed++; }

(async () => {
    await test('第一次使用：三首預設歌、5 分鐘；進到專區只準備好，不會自己開始播', async () => {
        const env = makeEnv();
        await env.enter();
        assert.equal(env.byId.get('calmList').children.length, 3);
        assert.deepEqual(plain(env.CM._test.DEFAULT_ITEMS.map(env.CM._test.idOf)), DEFAULT_IDS);
        assert.ok(env.calls.some(c => c[0] === 'cue' && c[1] === 'FS6o3qFimsc'));
        assert.equal(env.calls.filter(c => c[0] === 'load' || c[0] === 'play').length, 0);
        assert.equal(env.CM.isActive(), false);
    });

    await test('壞掉的本機資料：不合格的項目丟掉，畫面照常開', async () => {
        for (const saved of ['{oops', 'null', '[]', { items: 'x', minutes: 99, volume: 'loud', pos: 5 }]) {
            const env = makeEnv({ saved }); await env.enter();
            assert.equal(env.byId.get('calmList').children.length, 3, JSON.stringify(saved));
        }
        const { cleanItems } = makeEnv().CM._test;
        const out = plain(cleanItems([video(A), { videoId: '<script>', title: 'x' }, { list: 'bad id!' }, null, 'x', video(A, '重複'), { list: LIST, title: 'y'.repeat(300) }]));
        assert.equal(out.length, 2); assert.equal(out[1].list, LIST); assert.equal(out[1].title.length, 120);
        assert.equal(cleanItems(Array.from({ length: 80 }, (_, i) => video('abcdefghi' + String(i).padStart(2, '0')))).length, 50);
    });

    await test('老師刪光歌單後重新打開：維持空的，按按鈕才放回預設三首', async () => {
        const env = makeEnv({ saved: state({ items: [], updatedAt: 5 }) });
        await env.enter();
        assert.equal(env.byId.get('calmList').children.length, 0); assert.equal(env.byId.get('calmEmpty').hidden, false);
        env.press('calmRestore');
        assert.deepEqual(env.ids(), DEFAULT_IDS);
    });

    await test('加歌：查到歌名就加入；重複、不准嵌入、找不到、看不懂的都不加，並說明原因', async () => {
        const env = makeEnv({ saved: state(), oembed: url => url.includes(C) ? { status: 401 } : url.includes('aaaaaaaaaa2') ? { status: 404 } : { status: 200, title: '<b>新歌</b>' } });
        await env.enter();
        await env.add('https://youtu.be/bbbbbbbbbb1?si=x');
        assert.equal(env.saved().items.at(-1).title, '<b>新歌</b>', '歌名只當文字存');
        assert.ok(env.row(2).find(e => e.textContent === '<b>新歌</b>'));
        await env.add('https://youtu.be/' + A); assert.match(env.status(), /已經在歌單/);
        await env.add('https://youtu.be/' + C); assert.match(env.status(), /不允許/);
        await env.add('https://youtu.be/aaaaaaaaaa2'); assert.match(env.status(), /找不到/);
        await env.add('https://evil.example/x'); assert.match(env.status(), /看不懂/);
        assert.equal(env.saved().items.length, 3);
    });

    await test('查歌名連不上時照樣加入，播放後補上歌名；帶清單的影片網址先加單首，可改加整份', async () => {
        const env = makeEnv({ saved: state({ items: [] , updatedAt: 1 }), oembed: () => new Error('offline') });
        await env.enter();
        await env.add(`https://www.youtube.com/watch?v=${A}&list=${LIST}`);
        assert.deepEqual(env.ids(), ['v:' + A]);
        env.act(0, 'play'); await env.settle();
        assert.equal(env.saved().items[0].title, '播放器給的歌名');
        const env2 = makeEnv({ saved: state({ items: [], updatedAt: 1 }) }); await env2.enter();
        await env2.add(`https://www.youtube.com/watch?v=${A}&list=${LIST}`);
        env2.press('calmStatusAction'); await env2.settle();
        assert.deepEqual(env2.ids(), ['l:' + LIST], '改成整份清單，不留重複的單首');
    });

    await test('排序、刪除、復原', async () => {
        const env = makeEnv({ saved: state({ items: [video(A), video(B), video(C)] }) }); await env.enter();
        env.act(2, 'up'); assert.deepEqual(env.ids(), ['v:' + A, 'v:' + C, 'v:' + B]);
        env.act(0, 'down'); assert.deepEqual(env.ids(), ['v:' + C, 'v:' + A, 'v:' + B]);
        env.act(1, 'remove'); assert.deepEqual(env.ids(), ['v:' + C, 'v:' + B]);
        env.press('calmStatusAction'); assert.deepEqual(env.ids(), ['v:' + C, 'v:' + A, 'v:' + B]);
    });

    await test('刪掉正在播的歌：接著播下一首；刪到空了就停', async () => {
        const env = makeEnv({ saved: state() }); await env.enter();
        env.act(0, 'play'); await env.settle();
        assert.equal(env.player().id, A); assert.equal(env.player().state, 1);
        env.act(0, 'remove'); await env.settle();
        assert.equal(env.player().id, B); assert.equal(env.player().state, 1);
        env.act(0, 'remove'); await env.settle();
        assert.notEqual(env.player().state, 1);
    });

    await test('定時：只算真的在播的時間，最後 10 秒慢慢變小聲，時間到暫停並恢復音量', async () => {
        const env = makeEnv({ saved: state({ minutes: 3 }) }); await env.enter();
        env.press('calmToggle'); await env.settle();
        assert.equal(env.player().volume, 40); assert.equal(env.CM.isActive(), true);
        env.pass(60000); env.press('calmToggle'); env.pass(600000);          // 暫停很久不扣時間
        assert.equal(env.CM.isActive(), false);
        env.press('calmToggle'); env.pass(109000);
        assert.equal(env.player().volume, 40, '還剩 11 秒，還沒開始變小聲');
        env.pass(6000); assert.equal(env.player().volume, 20, '還剩 5 秒，音量剩一半');
        env.pass(5000);
        assert.equal(env.player().state, 2); assert.equal(env.CM.isActive(), false);
        await new Promise(r => setTimeout(r, 900));
        assert.equal(env.player().volume, 40);
        env.press('calmToggle'); env.pass(20000);
        assert.equal(env.player().state, 1, '再按一次是新的 3 分鐘');
    });

    await test('淡出到一半按暫停或改分鐘數：音量恢復，重新計時', async () => {
        const env = makeEnv({ saved: state({ minutes: 3 }) }); await env.enter();
        env.press('calmToggle'); await env.settle(); env.pass(175000);
        assert.equal(env.player().volume, 20);
        env.press('calmToggle'); assert.equal(env.player().volume, 40);
        env.press('calmToggle'); env.pass(60000); assert.equal(env.player().state, 1);
        env.pass(115000); assert.equal(env.player().volume, 20);
        env.press('calmMin10'); assert.equal(env.player().volume, 40);
        env.pass(60000); assert.equal(env.player().state, 1); assert.equal(env.saved().minutes, 10);
        env.press('calmMin0'); env.pass(3600000); assert.equal(env.player().state, 1, '一直播不會停');
        assert.equal(env.CM.isActive(), false, '一直播時不擋重要更新');
    });

    await test('從上次停的地方接著播；快播完的下次從頭；播完接下一首、最後一首接回第一首', async () => {
        const env = makeEnv({ saved: state({ minutes: 0 }) }); await env.enter();
        env.press('calmToggle'); await env.settle(); env.pass(120000); env.press('calmToggle');
        assert.equal(Math.round(env.saved().pos['v:' + A].t), 120);
        const again = makeEnv({ saved: env.saved() }); await again.enter();
        again.press('calmToggle'); await again.settle();
        assert.deepEqual(again.calls.find(c => c[0] === 'cue'), ['cue', A, 120]); assert.equal(again.player().state, 1);
        again.player().emit(0); await again.settle();
        assert.equal(again.calls.filter(c => c[0] === 'load').at(-1)[1], B);
        again.player().time = 3590; again.press('calmToggle');
        assert.equal(again.saved().pos['v:' + B].t, 0);
        again.press('calmToggle'); again.player().emit(0); await again.settle();
        assert.deepEqual(again.calls.filter(c => c[0] === 'load').at(-1), ['load', A, 0], '整首播完就從頭');
    });

    await test('影片不能播：跳下一首並標示；全部不能播就停下來說明，不會無限跳', async () => {
        const env = makeEnv({ saved: state({ items: [video(A), video(B), video(C)], current: 'v:' + B }), broken: [B] }); await env.enter();
        env.press('calmToggle'); await env.settle();
        assert.equal(env.player().id, C);
        assert.ok(env.row(1).find(e => /不能播/.test(e.textContent)));
        const all = makeEnv({ saved: state(), broken: [A, B] }); await all.enter();
        all.press('calmToggle'); await all.settle(); await all.settle();
        assert.ok(all.calls.filter(c => c[0] === 'load').length <= 2);
        assert.match(all.status(), /都不能播/); assert.equal(all.CM.isActive(), false);
    });

    await test('播放清單：清單裡還有下一首就交給 YouTube，整份播完才換歌單的下一項', async () => {
        const env = makeEnv({ saved: state({ items: [{ videoId: '', list: LIST, title: '清單' }, video(B)] }) }); await env.enter();
        env.press('calmToggle'); await env.settle();
        env.player().emit(0); await env.settle();
        assert.equal(env.calls.filter(c => c[0] === 'load').length, 0);
        env.press('calmNext'); assert.equal(env.player().index, 1);
        env.player().emit(0); await env.settle();
        assert.equal(env.calls.filter(c => c[0] === 'load').at(-1)[1], B);
    });

    await test('計時器音樂或安靜挑戰的麥克風一開：靜心音樂暫停；自己播放時會通知別人', async () => {
        for (const from of ['timer', 'quiet']) {
            const env = makeEnv({ saved: state() }); await env.enter();
            const heard = []; env.ctx.addEventListener('classmusic:play', e => heard.push(e.detail.from));
            env.press('calmToggle'); await env.settle();
            assert.deepEqual(heard, ['calm']); assert.equal(env.player().state, 1, '自己的通知不會停掉自己');
            env.leave(); assert.equal(env.section.classList.contains('calm-float'), true);
            env.music(from);
            assert.equal(env.player().state, 2, from); assert.equal(env.section.classList.contains('calm-float'), false);
        }
    });

    await test('切到其他功能：電腦縮到右下角繼續播、回來恢復；手機直接暫停；沒在播就不出現', async () => {
        const env = makeEnv({ saved: state() }); await env.enter();
        env.leave(); assert.equal(env.section.classList.contains('calm-float'), false);
        await env.enter(); env.press('calmToggle'); await env.settle();
        env.leave(); assert.equal(env.section.classList.contains('calm-float'), true); assert.equal(env.player().state, 1);
        env.press('calmMiniToggle'); env.leave();
        assert.equal(env.section.classList.contains('calm-float'), true, '在小播放器按暫停後換頁，還留著可以繼續播');
        env.press('calmMiniToggle'); await env.enter();
        assert.equal(env.section.classList.contains('calm-float'), false); assert.equal(env.player().state, 1);
        assert.equal(env.calls.filter(c => c[0] === 'create').length, 1, '來回切換不重建播放器');
        env.leave(); env.press('calmMiniClose');
        assert.equal(env.player().state, 2); assert.equal(env.section.classList.contains('calm-float'), false);
        const phone = makeEnv({ saved: state(), wide: false }); await phone.enter();
        phone.press('calmToggle'); await phone.settle(); phone.leave();
        assert.equal(phone.player().state, 2); assert.equal(phone.section.classList.contains('calm-float'), false);
    });

    await test('縮在角落時時間到：小播放器收起來並用文字提示', async () => {
        const env = makeEnv({ saved: state({ minutes: 3 }) }); await env.enter();
        env.press('calmToggle'); await env.settle(); env.leave(); env.pass(181000);
        assert.equal(env.section.classList.contains('calm-float'), false); assert.equal(env.toasts.length, 1);
    });

    await test('別的功能開瀏覽器全螢幕：疊到最上層；不支援的瀏覽器先暫停，離開全螢幕再接著播', async () => {
        const other = { contains: () => false };
        const env = makeEnv({ saved: state() }); await env.enter(); env.press('calmToggle'); await env.settle(); env.leave();
        env.document.fullscreenElement = other; env.fireDoc('fullscreenchange');
        assert.ok(env.calls.some(c => c[0] === 'showPopover')); assert.equal(env.player().state, 1);
        env.document.fullscreenElement = null; env.fireDoc('fullscreenchange');
        assert.equal(env.section.getAttribute('popover'), null);
        const old = makeEnv({ saved: state(), popover: false }); await old.enter(); old.press('calmToggle'); await old.settle(); old.leave();
        old.document.fullscreenElement = other; old.fireDoc('fullscreenchange'); assert.equal(old.player().state, 2);
        old.document.fullscreenElement = null; old.fireDoc('fullscreenchange'); assert.equal(old.player().state, 1);
    });

    await test('播放時保持螢幕不休眠，暫停就放掉', async () => {
        const env = makeEnv({ saved: state() }); await env.enter(); env.press('calmToggle'); await env.settle();
        env.press('calmToggle');
        assert.deepEqual(env.calls.filter(c => c[0] === 'hold' || c[0] === 'drop').map(c => c.join()), ['hold,calm', 'drop,calm']);
    });

    // ── 雲端 ──
    await test('雲端沒有：沒改過的預設歌單不上傳；改過的才傳，音量與播放位置不上傳', async () => {
        const cloud = new Map(), firebase = fakeFirebase('t1', cloud), env = makeEnv({ firebase }); await env.enter(); await env.CM.syncNow();
        assert.equal(firebase.sets.length, 0);
        env.act(0, 'down'); await env.CM.syncNow();
        const doc = cloud.get(PATH);
        assert.deepEqual(Object.keys(doc).sort(), ['items', 'minutes', 'updatedAt']);
        assert.equal(doc.items[0].videoId, 'gCJIfHrwDdg'); assert.equal(env.saved().base, doc.updatedAt);
    });

    await test('換一台電腦登入：帶回雲端歌單與分鐘數，音量維持這台的', async () => {
        const cloud = new Map([[PATH, { items: [video(C, '雲端歌')], minutes: 10, updatedAt: 77 }]]);
        const env = makeEnv({ firebase: fakeFirebase('t1', cloud) }); await env.enter(); await env.CM.syncNow();
        assert.deepEqual(env.ids(), ['v:' + C]); assert.equal(env.saved().minutes, 10); assert.equal(env.saved().volume, 50);
        assert.equal(env.calls.filter(c => c[0] === 'load').length, 0);
    });

    await test('沒登入時先加了一首，登入後和雲端合併：兩邊都留著，刪掉的預設歌不會跑回來', async () => {
        const cloud = new Map([[PATH, { items: [video(A), video(B)], minutes: 10, updatedAt: 77 }]]), firebase = fakeFirebase('t1', cloud, false);
        const env = makeEnv({ firebase }); await env.enter(); await env.add('https://youtu.be/' + C);
        firebase.signedIn = true; await env.CM.syncNow();
        assert.deepEqual(env.ids(), ['v:' + A, 'v:' + B, 'v:' + C]);
        assert.deepEqual(cloud.get(PATH).items.map(i => i.videoId), [A, B, C]);
    });

    await test('兩台各改各的：合併；只有雲端變就跟上；只有這台變就上傳', async () => {
        const { reconcile } = makeEnv().CM._test;
        const local = state({ owner: 't1', base: 10, updatedAt: 20, items: [video(A), video(C)] });
        const both = plain(reconcile(local, { items: [video(B)], minutes: 3, updatedAt: 15 }, 't1', 99));
        assert.deepEqual(both.state.items.map(i => i.videoId), [B, A, C]); assert.equal(both.push, true); assert.equal(both.state.updatedAt, 99);
        const theirs = plain(reconcile({ ...local, updatedAt: 10 }, { items: [], minutes: 3, updatedAt: 15 }, 't1', 99));
        assert.deepEqual(theirs.state.items, []); assert.equal(theirs.push, false); assert.equal(theirs.state.base, 15);
        const mine = plain(reconcile(local, { items: [video(B)], minutes: 3, updatedAt: 10 }, 't1', 99));
        assert.deepEqual(mine.state.items.map(i => i.videoId), [A, C]); assert.equal(mine.push, true);
    });

    await test('同一台電腦換另一位老師：回到預設歌單，不把前一位的歌傳進新帳號', async () => {
        const cloud = new Map(), firebase = fakeFirebase('t2', cloud), env = makeEnv({ firebase, saved: state({ owner: 't1', updatedAt: 9, base: 3 }) });
        await env.enter(); await env.CM.syncNow();
        assert.deepEqual(env.ids(), DEFAULT_IDS); assert.equal(firebase.sets.length, 0); assert.equal(env.saved().volume, 40);
    });

    await test('雲端資料壞掉：不拿來蓋掉這台；讀取途中換帳號就作廢', async () => {
        const { reconcile } = makeEnv().CM._test, local = state({ owner: 't1', base: 5, updatedAt: 5 });
        for (const bad of [{ items: 'x', updatedAt: 9 }, { items: [{ videoId: '<x>' }], updatedAt: 9 }, { items: [video(C)], updatedAt: 'x' }, null])
            assert.deepEqual(plain(reconcile(local, bad, 't1', 99)).state.items.map(i => i.videoId), [A, B]);
        const cloud = new Map([[PATH, { items: [video(C)], minutes: 5, updatedAt: 7 }]]), firebase = fakeFirebase('t1', cloud);
        const env = makeEnv({ firebase, saved: state() });
        firebase.beforeGet = async () => { firebase.uid = 't2'; };
        await env.CM.syncNow(); assert.equal(env.store.has(KEY) && env.ids().includes('v:' + C), false);
    });

    await test('同步途中老師又改了歌單：不會漏傳', async () => {
        const cloud = new Map(), firebase = fakeFirebase('t1', cloud), env = makeEnv({ firebase, saved: state({ updatedAt: 1 }) }); await env.enter();
        await env.CM.syncNow(); env.act(0, 'down'); const p = env.CM.syncNow(); env.press('calmMin15'); await p; await env.CM.syncNow();
        assert.equal(cloud.get(PATH).minutes, 15); assert.equal(env.saved().updatedAt, env.saved().base);
    });

    await test('換歌還在載入時寫「載入中」，倒數不走；真的播了才寫「播放中」', async () => {
        const env = makeEnv({ saved: state() }); await env.enter();
        env.press('calmToggle'); await env.settle();
        const before = env.byId.get('calmTime').textContent;
        env.player().emit(3);                                 // YouTube 還在緩衝（黑畫面）
        const tag = () => env.row(0).find(e => /^(▶ 播放中|⏳ 載入中)$/.test(e.textContent)).textContent;
        assert.equal(tag(), '⏳ 載入中');
        assert.match(env.byId.get('calmNow').textContent, /載入中.*歌 A/);
        env.pass(5000);
        assert.equal(env.byId.get('calmTime').textContent, before, '還沒出聲就不能扣時間');
        env.player().emit(1);
        assert.equal(tag(), '▶ 播放中');
        assert.doesNotMatch(env.byId.get('calmNow').textContent, /載入中/);
    });

    await test('先播廣告時 8 秒後說明「可能正在播廣告」，音樂真的開始就收起來', async () => {
        const env = makeEnv({ saved: state() }); await env.enter();
        env.press('calmToggle'); await env.settle();
        env.player().emit(3); env.player().emit(-1);          // 正式網域實測：播廣告時停在 -1，廣告完才變 1
        assert.equal(env.status(), '');
        env.fireSlow();
        assert.match(env.status(), /^可能正在播廣告，播完音樂就會開始/);
        assert.match(env.status(), /黑的.*播放鍵/, '也要顧到不是廣告、真的卡住的情況');
        env.player().emit(1);
        assert.equal(env.status(), '');
    });

    await test('iPhone／iPad 不能由網頁調音量：收起滑桿、說明改按音量鍵，最後 10 秒用文字提醒', async () => {
        const phone = makeEnv({ saved: state({ minutes: 3 }), volumeLocked: true }); await phone.enter();
        assert.equal(phone.byId.get('calmVolumeRow').hidden, true);
        assert.equal(phone.byId.get('calmVolumeNote').hidden, false);
        assert.match(phone.byId.get('calmFadeHint').textContent, /直接停/);
        phone.press('calmToggle'); await phone.settle();
        phone.pass(165000); assert.doesNotMatch(phone.byId.get('calmGuide').textContent, /快停了/);
        phone.pass(7000); assert.match(phone.byId.get('calmGuide').textContent, /快停了/);
        phone.pass(9000); assert.match(phone.byId.get('calmGuide').textContent, /靜心時間結束/);
        const pc = makeEnv({ saved: state({ minutes: 3 }) }); await pc.enter();
        assert.notEqual(pc.byId.get('calmVolumeRow').hidden, true);
        pc.press('calmToggle'); await pc.settle(); pc.pass(172000);
        assert.doesNotMatch(pc.byId.get('calmGuide').textContent, /快停了/);
    });

    await test('主頁面與各模組都接好線', async () => {
        const read = f => fs.readFileSync(f, 'utf8'), html = read('classnew.html');
        assert.match(html, /onclick="showSection\('calm'\)"/); assert.match(html, /id="calm-section" class="section [^"]*hidden/);
        assert.match(html.match(/VALID_SECTIONS = \[[^\]]+\]/)[0], /'calm'/);
        assert.match(html, /js\/calm-music\.js\?v=/); assert.match(html, /css\/calm-music\.css\?v=/);
        assert.match(html, /js\/timer-bgm\.js\?v=/, '網址解析與角落位置計算在計時器音樂檔裡，兩個都要載入');
        assert.match(read('js/timer-bgm.js'), /window\.TimerBgm = \{ parseYouTube, cornerClearance,/);
        assert.match(read('js/timer-bgm.js'), /classmusic:play/); assert.match(read('js/quiet-challenge.js'), /classmusic:play/);
        assert.match(read('js/account-vault.js'), new RegExp(`'${KEY}'`)); assert.match(read('js/usage-notify.js'), /calm: '靜心音樂'/);
        assert.match(read('js/firebase-config.js'), /CalmMusic\?\.isActive/);
        for (const f of ['./js/calm-music.js', './css/calm-music.css']) assert.ok(read('sw.js').includes(`'${f}'`), f);
    });

    console.log(`${passed} calm music checks passed`);
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
