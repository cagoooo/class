// 計時背景音樂（v3.68.0）：網址解析，以及跟著計時器開始／停止／倒數淡出／時間到停止
const fs = require('fs'), vm = require('vm'), assert = require('node:assert/strict');

// 假的 Firebase：路徑 → 文件內容的 Map；記錄讀與寫的次數
function fakeFirebase(uid, cloud, signedIn = true) {
    const state = { signedIn, uid, gets: 0, sets: [], authCallbacks: [] };
    const ref = path => ({
        get: async () => { state.gets++; return { exists: cloud.has(path), data: () => JSON.parse(JSON.stringify(cloud.get(path))) }; },
        set: async (obj, opts) => { state.sets.push([path, JSON.parse(JSON.stringify(obj)), opts]); cloud.set(path, opts?.merge ? { ...(cloud.get(path) || {}), ...JSON.parse(JSON.stringify(obj)) } : JSON.parse(JSON.stringify(obj))); }
    });
    const db = { collection: a => ({ doc: b => ({ collection: c => ({ doc: d => ref(`${a}/${b}/${c}/${d}`) }) }) }) };
    state.config = {
        canWriteCloud: () => state.signedIn, getCurrentUserId: () => state.uid, getDb: () => db,
        onAuthStateChanged: cb => { state.authCallbacks.push(cb); }
    };
    return state;
}

function makeEnv(saved, firebaseState, volumeLocked) {
    const store = new Map(saved ? [['timerBgmSettings', JSON.stringify(saved)]] : []);
    const listeners = {}, intervals = [];
    class El {
        constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.classList = new Set(); this.classList.contains = c => this.classList.has(c); this.classList.toggle = (c, on) => { (on ?? !this.classList.has(c)) ? this.classList.add(c) : this.classList.delete(c); }; this.listeners = {}; this.style = {}; this.hidden = false; this.value = ''; this.textContent = ''; }
        set innerHTML(html) { this._html = html; for (const m of html.matchAll(/id="([^"]+)"/g)) { const e = new El('x'); e.id = m[1]; byId.set(m[1], e); } }
        get innerHTML() { return this._html || ''; }
        querySelector(sel) { return byId.get(sel.replace('#', '')) || null; }
        querySelectorAll() { return []; }
        addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
        insertAdjacentElement(_, el) { if (el.id) byId.set(el.id, el); return el; }
        append(...c) { this.children.push(...c); }
        replaceChildren(...c) { this.children = c; }
        appendChild(c) { this.children.push(c); return c; }
        setAttribute(k, v) { this.attrs[k] = v; }
        toggleAttribute(k, on) { this.hidden = !!on; }
        get parentElement() { return byId.get('timerDisplayBox'); }
    }
    const byId = new Map();
    for (const id of ['countdownQuickTimers', 'timerProgress', 'timerDisplayBox', 'timer-section', 'timerFullscreenModal']) { const e = new El('div'); e.id = id; byId.set(id, e); }
    byId.get('timer-section').classList.add('hidden');
    let timer = { running: false, mode: 'countdown', total: 300, original: 300 };
    const calls = [];
    class FakePlayer {
        constructor(target, opts) { this.opts = opts; this.volume = null; calls.push(['create', opts.videoId, opts.playerVars.list]); this.readyTimer = setTimeout(() => opts.events.onReady(), 0); }
        setVolume(v) { this.volume = v; calls.push(['volume', v]); }
        playVideo() { calls.push(['play']); this.opts.events.onStateChange({ data: 1 }); }
        pauseVideo() { calls.push(['pause']); this.opts.events.onStateChange({ data: 2 }); }
        seekTo() {} destroy() { clearTimeout(this.readyTimer); calls.push(['destroy']); }   // 真的播放器銷毀後不會再回報 onReady
        getVideoData() { return { title: '測試音樂' }; }
    }
    const ctx = {
        console, setTimeout, clearTimeout, URL, JSON, Math, Number, Promise,
        localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
        location: { origin: 'https://example.test' },
        document: {
            readyState: 'complete', head: new El('head'),
            getElementById: id => byId.get(id) || null,
            createElement: tag => {
                const e = new El(tag);
                // iPhone／iPad：設了音量看似成功，下一刻就彈回 1（WebKit HTMLMediaElement::setVolume）
                if (tag === 'video' && volumeLocked) { let v = 1; Object.defineProperty(e, 'volume', { get: () => v, set: n => { v = n; setTimeout(() => { v = 1; }, 0); } }); }
                return e;
            },
            addEventListener() {}
        },
        MutationObserver: class { observe() {} },
        addEventListener: (t, fn) => { (listeners[t] ||= []).push(fn); },
        setInterval: fn => { intervals.push(fn); return 1; },
        getTimerState: () => ({ ...timer }),
        YT: { Player: FakePlayer, PlayerState: { PLAYING: 1, PAUSED: 2, BUFFERING: 3, ENDED: 0 } }
    };
    if (firebaseState) ctx.FirebaseConfig = firebaseState.config;
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync('js/timer-bgm.js', 'utf8'), ctx);
    return {
        ctx, store, calls, byId,
        tick: () => intervals.forEach(f => f()),
        setTimer: t => { timer = { ...timer, ...t }; },
        fire: t => (listeners[t] || []).forEach(f => f()),
        settle: () => new Promise(r => setTimeout(r, 5))
    };
}

let passed = 0;
async function test(name, fn) { await fn(); console.log('PASS', name); passed++; }

(async () => {
    await test('看得懂各種 YouTube 網址，看不懂的一律拒絕', async () => {
        const { parseYouTube: p } = makeEnv().ctx.TimerBgm;
        assert.deepEqual({ ...p('https://www.youtube.com/watch?v=dQw4w9WgXcQ') }, { videoId: 'dQw4w9WgXcQ', list: null });
        assert.equal(p('https://youtu.be/dQw4w9WgXcQ?si=abc').videoId, 'dQw4w9WgXcQ');
        assert.equal(p('youtube.com/shorts/dQw4w9WgXcQ').videoId, 'dQw4w9WgXcQ');
        assert.equal(p('https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=30').videoId, 'dQw4w9WgXcQ');
        assert.equal(p('https://music.youtube.com/watch?v=dQw4w9WgXcQ').videoId, 'dQw4w9WgXcQ');
        assert.equal(p('https://www.youtube.com/live/dQw4w9WgXcQ').videoId, 'dQw4w9WgXcQ');
        assert.equal(p('https://www.youtube.com/playlist?list=PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG').list, 'PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG');
        const both = p('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG');
        assert.equal(both.videoId, 'dQw4w9WgXcQ'); assert.equal(both.list, 'PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG');
        for (const bad of ['', 'hello', 'https://evil.example/watch?v=dQw4w9WgXcQ', 'https://www.youtube.com/watch?v=<script>', 'javascript:alert(1)', 'https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ'])
            assert.equal(p(bad), null, bad);
    });

    await test('按開始播放、停止暫停，倒數最後 5 秒變小聲，時間到停止並恢復音量', async () => {
        const env = makeEnv({ url: 'https://youtu.be/dQw4w9WgXcQ', enabled: true, volume: 60 });
        env.setTimer({ running: true, total: 300 }); env.tick(); await env.settle(); env.tick();
        assert.ok(env.calls.some(c => c[0] === 'create' && c[1] === 'dQw4w9WgXcQ'));
        assert.ok(env.calls.some(c => c[0] === 'play'));
        env.calls.length = 0;
        env.setTimer({ total: 4 }); env.tick();
        assert.deepEqual(env.calls.filter(c => c[0] === 'volume').at(-1), ['volume', 48]);   // 60 × 4/5
        env.setTimer({ total: 1 }); env.tick();
        assert.deepEqual(env.calls.filter(c => c[0] === 'volume').at(-1), ['volume', 12]);
        env.calls.length = 0;
        env.setTimer({ running: false, total: 300 }); env.fire('timer:finished'); env.tick();
        assert.ok(env.calls.some(c => c[0] === 'pause'));
        assert.deepEqual(env.calls.filter(c => c[0] === 'volume').at(-1), ['volume', 60]);
        env.calls.length = 0;
        env.setTimer({ running: true }); env.tick();
        assert.ok(env.calls.some(c => c[0] === 'play'));
        env.setTimer({ running: false }); env.tick();
        assert.ok(env.calls.some(c => c[0] === 'pause'));
    });

    await test('關閉自動播放或沒設定網址：計時完全不碰音樂、也不載入播放器', async () => {
        const off = makeEnv({ url: 'https://youtu.be/dQw4w9WgXcQ', enabled: false, volume: 60 });
        off.setTimer({ running: true }); off.tick(); await off.settle();
        assert.equal(off.calls.filter(c => c[0] === 'play').length, 0);
        const none = makeEnv();
        none.setTimer({ running: true }); none.tick(); await none.settle();
        assert.equal(none.calls.length, 0);
    });

    await test('正數計時也一樣跟著播放與暫停（不做淡出）', async () => {
        const env = makeEnv({ url: 'https://youtu.be/dQw4w9WgXcQ', enabled: true, volume: 50 });
        env.setTimer({ running: true, mode: 'stopwatch', total: 3 }); env.tick(); await env.settle(); env.tick();
        assert.ok(env.calls.some(c => c[0] === 'play'));
        assert.equal(env.calls.filter(c => c[0] === 'volume' && c[1] < 50).length, 0);
    });

    // timer:finished 的處理：pause → 還原音量 → setTimeout(0) 後若「自動播放開著、有網址、計時又在跑」就 play()
    // 舊版：只有 pause，之後靠每半秒的檢查看「停了又開始」；番茄鐘在 timer:finished 的同一瞬間就開始下一段，
    //       running 一直是 true、檢查看不到變化，音樂從此不再自己播（指令序列只有 play → pause）。
    await test('番茄鐘：timer:finished 的同一瞬間就開始下一段（running 一直是 true）→ 事件後音樂接著播', async () => {
        const env = makeEnv({ url: 'https://youtu.be/dQw4w9WgXcQ', enabled: true, volume: 60 });
        env.setTimer({ running: true, total: 300 }); env.tick(); await env.settle(); env.tick();
        assert.ok(env.calls.some(c => c[0] === 'play'), '先確認專注階段有在播');
        env.calls.length = 0;
        env.setTimer({ total: 1500 });            // 下一段已經開始，計時器從頭到尾都在跑
        env.fire('timer:finished');
        assert.deepEqual(env.calls.map(c => c[0]), ['pause', 'volume'], '事件當下先暫停並還原音量');
        assert.deepEqual(env.calls.at(-1), ['volume', 60]);
        await env.settle();                       // 執行 setTimeout(0) 的 callback
        assert.equal(env.calls.at(-1)[0], 'play', '舊版這裡沒有 play，音樂就此停住');
        assert.equal(env.calls.filter(c => c[0] === 'play').length, 1);
        env.tick();                               // 之後每半秒的檢查不會重複下指令
        assert.equal(env.calls.filter(c => c[0] === 'play').length, 1);
    });

    await test('一般倒數結束（running=false）：timer:finished 後音樂維持暫停，不再 play', async () => {
        const env = makeEnv({ url: 'https://youtu.be/dQw4w9WgXcQ', enabled: true, volume: 60 });
        env.setTimer({ running: true, total: 300 }); env.tick(); await env.settle(); env.tick();
        env.calls.length = 0;
        env.setTimer({ running: false, total: 300 });
        env.fire('timer:finished');
        await env.settle();
        assert.ok(env.calls.some(c => c[0] === 'pause'));
        assert.equal(env.calls.filter(c => c[0] === 'play').length, 0);
        env.tick();
        assert.equal(env.calls.filter(c => c[0] === 'play').length, 0);
    });

    await test('關閉自動播放或沒設定網址：timer:finished 即使計時又在跑也不硬播、不載入播放器', async () => {
        const off = makeEnv({ url: 'https://youtu.be/dQw4w9WgXcQ', enabled: false, volume: 60 });
        off.setTimer({ running: true }); off.fire('timer:finished'); await off.settle();
        assert.equal(off.calls.filter(c => c[0] === 'play').length, 0);
        const none = makeEnv();
        none.setTimer({ running: true }); none.fire('timer:finished'); await none.settle();
        assert.equal(none.calls.length, 0);
    });

    // ── 雲端同步（v3.76.4）──
    const X = 'https://youtu.be/dQw4w9WgXcQ', Y = 'https://youtu.be/9bZkp7q19f0', PATH = 'users/t1/_meta/timerBgm';
    const withCloud = (saved, cloud, uid = 't1', signedIn = true) => { const fb = fakeFirebase(uid, cloud, signedIn); return { fb, env: makeEnv(saved, fb) }; };
    const local = env => JSON.parse(env.store.get('timerBgmSettings'));

    await test('雲端還沒有：這台設好的 BGM 當第一份傳上去，音量不上傳', async () => {
        const cloud = new Map();
        const { env } = withCloud({ url: X, enabled: true, volume: 35, recent: [{ url: X, title: '歌 A' }] }, cloud);
        assert.equal(await env.ctx.TimerBgm.syncNow(), true);
        const doc = cloud.get(PATH);
        assert.equal(doc.url, X); assert.equal(doc.enabled, true); assert.ok(doc.updatedAt > 0);
        assert.deepEqual(doc.recent, [{ url: X, title: '歌 A' }]);
        assert.equal('volume' in doc, false);
        assert.equal(local(env).owner, 't1');
    });

    await test('換一台電腦登入：網址、開關、最近使用都從雲端帶回來，音量維持這台自己的，畫面也跟著更新', async () => {
        const cloud = new Map([[PATH, { url: Y, enabled: false, updatedAt: 1000, recent: [{ url: Y, title: '歌 B' }] }]]);
        const { env } = withCloud(null, cloud);
        await env.ctx.TimerBgm.syncNow();
        const s = local(env);
        assert.equal(s.url, Y); assert.equal(s.enabled, false); assert.equal(s.volume, 60); assert.equal(s.recent[0].title, '歌 B');
        assert.equal(env.byId.get('timerBgmUrl').value, Y);
        assert.equal(env.byId.get('timerBgmEnabled').checked, false);
        assert.equal(env.calls.filter(c => c[0] === 'play').length, 0, '帶回設定不能自己開始播');
    });

    await test('兩台設定不同：較新的那邊為準，被換掉的舊歌留在最近使用', async () => {
        const cloud = new Map([[PATH, { url: Y, enabled: true, updatedAt: 2000, recent: [{ url: Y, title: '新歌' }] }]]);
        const { env } = withCloud({ url: X, enabled: true, volume: 60, updatedAt: 1000, owner: 't1', recent: [{ url: X, title: '舊歌' }] }, cloud);
        await env.ctx.TimerBgm.syncNow();
        const s = local(env);
        assert.equal(s.url, Y); assert.equal(s.updatedAt, 2000);
        assert.deepEqual(s.recent.map(r => r.title), ['新歌', '舊歌']);
        const doc = cloud.get(PATH);
        assert.equal(doc.url, Y); assert.equal(doc.updatedAt, 2000, '只補最近清單，不動網址與時間');
        assert.deepEqual(doc.recent.map(r => r.title), ['新歌', '舊歌']);
        // 反過來：這台比較新 → 以這台為準
        const cloud2 = new Map([[PATH, { url: Y, enabled: true, updatedAt: 2000, recent: [] }]]);
        const b = withCloud({ url: X, enabled: false, volume: 60, updatedAt: 3000, owner: 't1', recent: [] }, cloud2);
        await b.env.ctx.TimerBgm.syncNow();
        assert.equal(cloud2.get(PATH).url, X); assert.equal(cloud2.get(PATH).enabled, false); assert.equal(cloud2.get(PATH).updatedAt, 3000);
        assert.equal(local(b.env).url, X);
    });

    await test('升級前就設好的舊設定（沒有時間）：雲端已有別台的 → 以雲端為準；雲端沒有 → 這台成為第一份', async () => {
        const cloud = new Map([[PATH, { url: Y, enabled: true, updatedAt: 1500, recent: [] }]]);
        const a = withCloud({ url: X, enabled: true, volume: 60, recent: [{ url: X, title: '舊歌' }] }, cloud);
        await a.env.ctx.TimerBgm.syncNow();
        assert.equal(local(a.env).url, Y);
        assert.ok(local(a.env).recent.some(r => r.url === X), '舊歌還找得到');
        const cloud2 = new Map();
        const b = withCloud({ url: X, enabled: true, volume: 60, recent: [] }, cloud2);
        await b.env.ctx.TimerBgm.syncNow();
        assert.equal(cloud2.get(PATH).url, X); assert.ok(cloud2.get(PATH).updatedAt > 0);
    });

    await test('老師在畫面按「套用」換歌、按 ✕ 清除：稍後都會同步到雲端，另一台跟著清空', async () => {
        const cloud = new Map();
        const a = withCloud({ url: X, enabled: true, volume: 60, updatedAt: 1000, owner: 't1', recent: [] }, cloud);
        a.env.byId.get('timerBgmUrl').value = Y;
        a.env.byId.get('timerBgmApply').listeners.click[0]();
        assert.equal(await a.env.ctx.TimerBgm.flush(), true);
        assert.equal(cloud.get(PATH).url, Y); assert.ok(cloud.get(PATH).updatedAt > 1000);
        a.env.byId.get('timerBgmClear').listeners.click[0]();
        await a.env.ctx.TimerBgm.flush();
        assert.equal(cloud.get(PATH).url, '');
        const b = withCloud({ url: X, enabled: true, volume: 60, updatedAt: 1000, owner: 't1', recent: [] }, cloud);
        await b.env.ctx.TimerBgm.syncNow();
        assert.equal(local(b.env).url, '');
        assert.equal(b.env.byId.get('timerBgmPlayerBox').hidden, true);
    });

    await test('同一台電腦換另一位老師登入：不把前一位的歌帶進新帳號，雲端沒有就從空白開始', async () => {
        const cloud = new Map();
        const { env, fb } = withCloud({ url: X, enabled: true, volume: 40, updatedAt: 5000, owner: 'teacherA', recent: [{ url: X, title: 'A 的歌' }] }, cloud, 'teacherB');
        await env.ctx.TimerBgm.syncNow();
        const s = local(env);
        assert.equal(s.url, ''); assert.deepEqual(s.recent, []); assert.equal(s.owner, 'teacherB'); assert.equal(s.volume, 40, '音量是這台電腦的');
        assert.equal(fb.sets.length, 0, '什麼都不上傳');
        // 新老師雲端已有自己的 → 帶入
        const cloud2 = new Map([['users/teacherB/_meta/timerBgm', { url: Y, enabled: true, updatedAt: 10, recent: [] }]]);
        const b = withCloud({ url: X, enabled: true, volume: 40, updatedAt: 5000, owner: 'teacherA', recent: [] }, cloud2, 'teacherB');
        await b.env.ctx.TimerBgm.syncNow();
        assert.equal(local(b.env).url, Y);
    });

    await test('雲端資料不可信：非 YouTube 網址當作沒有、不合格的清單項目丟掉、標題只當文字', async () => {
        const cloud = new Map([[PATH, { url: 'https://evil.example/x', enabled: true, updatedAt: 99999, recent: [
            { url: 'https://evil.example/', title: '壞' }, { url: Y, title: '<b>好</b>' }, { url: 'javascript:alert(1)', title: 'x' }, 'oops', null] }]]);
        const { env } = withCloud({ url: X, enabled: true, volume: 60, updatedAt: 100, owner: 't1', recent: [] }, cloud);
        await env.ctx.TimerBgm.syncNow();
        const s = local(env);
        assert.equal(s.url, X, '壞網址不能換掉這台的歌');
        assert.deepEqual(s.recent.map(r => r.url), [Y]);
        assert.equal(cloud.get(PATH).url, X, '用這台的好設定修復雲端');
    });

    await test('計時進行中不換歌也不讀雲端；結束後再對齊', async () => {
        const cloud = new Map([[PATH, { url: Y, enabled: true, updatedAt: 9000, recent: [] }]]);
        const { env, fb } = withCloud({ url: X, enabled: true, volume: 60, updatedAt: 100, owner: 't1', recent: [] }, cloud);
        env.setTimer({ running: true });
        assert.equal(await env.ctx.TimerBgm.syncNow(), false);
        assert.equal(fb.gets, 0); assert.equal(local(env).url, X);
        env.setTimer({ running: false });
        assert.equal(await env.ctx.TimerBgm.syncNow(), true);
        assert.equal(local(env).url, Y);
    });

    await test('沒登入：換歌只存這台、完全不碰雲端；之後登入，這台較新就補傳上去', async () => {
        const cloud = new Map([[PATH, { url: Y, enabled: true, updatedAt: 1000, recent: [] }]]);
        const { env, fb } = withCloud({ url: X, enabled: true, volume: 60, recent: [] }, cloud, 't1', false);
        env.byId.get('timerBgmUrl').value = X;
        env.byId.get('timerBgmApply').listeners.click[0]();
        assert.equal(await env.ctx.TimerBgm.syncNow(), false);
        await env.ctx.TimerBgm.flush();
        assert.equal(fb.gets, 0); assert.equal(fb.sets.length, 0);
        assert.ok(local(env).updatedAt > 1000);
        fb.signedIn = true;
        fb.authCallbacks.forEach(f => f());          // 登入完成
        await env.settle();
        assert.equal(cloud.get(PATH).url, X);
    });

    await test('播放時查到歌名：只更新雲端的最近使用清單，不會用這台的舊網址蓋掉別台剛換的歌', async () => {
        const cloud = new Map([[PATH, { url: Y, enabled: true, updatedAt: 5000, recent: [] }]]);
        const { env } = withCloud({ url: X, enabled: true, volume: 60, updatedAt: 2000, owner: 't1', recent: [] }, cloud);
        env.setTimer({ running: true, total: 300 }); env.tick(); await env.settle();
        assert.equal(await env.ctx.TimerBgm.flush(), true);
        const doc = cloud.get(PATH);
        assert.equal(doc.url, Y); assert.equal(doc.updatedAt, 5000);
        assert.deepEqual(doc.recent, [{ url: X, title: '測試音樂' }]);
    });

    await test('iPhone／iPad 不能由網頁調音量：滑桿收起來，改提示按機身音量鍵；電腦照舊', async () => {
        const wait = () => new Promise(r => setTimeout(r, 160));
        const phone = makeEnv(null, null, true), pc = makeEnv(null, null, false);
        assert.equal(await phone.ctx.TimerBgm.volumeLocked(), true);
        assert.equal(await pc.ctx.TimerBgm.volumeLocked(), false);
        await wait();
        assert.equal(phone.byId.get('timerBgmVolume').hidden, true);
        assert.equal(phone.byId.get('timerBgmVolumeNote').hidden, false);
        assert.doesNotMatch(phone.byId.get('timerBgmFadeHint').textContent, /變小聲再?，?時間到就停/);
        assert.match(phone.byId.get('timerBgmFadeHint').textContent, /直接停/);
        assert.notEqual(pc.byId.get('timerBgmVolume').hidden, true);
    });

    console.log(`${passed} timer bgm checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
