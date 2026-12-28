'use strict';
// v3.78.0：按左上角「班級小管家」回到主頁（功能選單在最上面、網址不留 #區塊名）
const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const html = fs.readFileSync('classnew.html', 'utf8'), nav = fs.readFileSync('js/navigation-enhancement.js', 'utf8');
let passed = 0;
async function test(name, fn) { await fn(); console.log('PASS', name); passed++; }

const goHomeSource = () => { const m = /\n {8}function goHome\(\) \{[\s\S]*?\n {8}\}\r?\n/.exec(html); assert.ok(m, 'classnew.html 要有 goHome()'); return m[0]; };

async function makeEnv({ hash = '#points', reducedMotion = false, showFails = false } = {}) {
    const env = { shown: [], scrolls: [], url: null };
    const location = { hash, pathname: '/class/classnew.html', search: '?t=1' };
    const ctx = {
        console: { log() {}, warn() {}, error() {} }, setTimeout: fn => setTimeout(fn, 0), Math, location,
        history: { replaceState: (_a, _b, url) => { env.url = url; location.hash = url.startsWith('#') ? url : ''; } },
        matchMedia: () => ({ matches: reducedMotion }), pageYOffset: 0,
        scrollTo: o => env.scrolls.push({ top: o.top, behavior: o.behavior }),
        document: {
            readyState: 'complete', querySelector: () => ({ offsetHeight: 80 }),
            getElementById: () => ({ getBoundingClientRect: () => ({ top: 700 }) })
        },
        showSection: name => { if (showFails) throw new Error('壞掉'); env.shown.push(name); ctx.history.replaceState(null, '', '#' + name); }
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(nav, ctx);                              // 會把 showSection 包成「切換後自動往下捲到該區塊」
    vm.runInContext(goHomeSource(), ctx);
    env.wait = () => new Promise(r => setTimeout(r, 15));
    await env.wait();
    return Object.assign(env, { ctx });
}

(async () => {
    await test('左上角的名稱是按鈕，按了回主頁；版本徽章不包在裡面，照舊開版本面板', () => {
        const m = /<button\b[^>]*id="brand-home"[^>]*>[\s\S]*?<\/button>/.exec(html);
        assert.ok(m, '要有 #brand-home 按鈕');
        assert.match(m[0], /type="button"/); assert.match(m[0], /onclick="goHome\(\)"/);
        assert.match(m[0], /班級小管家/); assert.match(m[0], /回到主頁/);
        assert.doesNotMatch(m[0], /app-version-badge/, '按鈕裡不能再包一個可以按的東西');
        assert.match(html, /id="app-version-badge"/);
    });

    await test('回主頁：顯示預設的學生管理、畫面捲到最上面、網址不留區塊名', async () => {
        const env = await makeEnv();
        env.ctx.goHome(); await env.wait();
        assert.deepEqual(env.shown, ['students']);
        assert.deepEqual(env.scrolls, [{ top: 0, behavior: 'smooth' }], '只能捲到最上面，不能又被帶到區塊');
        assert.equal(env.url, '/class/classnew.html?t=1');
    });

    await test('回主頁之後再點功能，照舊自動捲到該功能', async () => {
        const env = await makeEnv();
        env.ctx.goHome(); await env.wait(); env.scrolls.length = 0;
        env.ctx.showSection('points'); await env.wait();
        assert.deepEqual(env.scrolls, [{ top: 600, behavior: 'smooth' }]);
    });

    await test('切換時出錯也要能回到最上面，而且不影響之後的自動捲動', async () => {
        const env = await makeEnv({ showFails: true });
        env.ctx.goHome(); await env.wait();
        assert.deepEqual(env.scrolls, [{ top: 0, behavior: 'smooth' }]);
        assert.ok(!env.ctx.__goingHome);
    });

    await test('系統設定減少動畫時直接到最上面', async () => {
        const env = await makeEnv({ reducedMotion: true });
        env.ctx.goHome(); await env.wait();
        assert.deepEqual(env.scrolls, [{ top: 0, behavior: 'auto' }]);
    });

    console.log(`${passed} brand home checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
