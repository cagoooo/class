// 浮動按鈕和備份提醒卡不可以擋住主頁的功能選單（v3.79.0）
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '..'), read = f => fs.readFileSync(path.join(root, f), 'utf8');
const html = read('classnew.html');
let pass = 0; const test = (name, fn) => { fn(); pass++; console.log('PASS ' + name); };
const rect = (top, bottom, left = 0, right = 390) => ({ top, bottom, left, right, width: right - left, height: bottom - top });

// 假的手機畫面：標題列到 98，選單 114～930，底下留一列 60 給按鈕；捲動時選單和那一列一起往上
function page({ dockHeight = 60, cards = [rect(850, 930, 0, 189), rect(666, 746, 200, 378)] } = {}) {
    let y = 0, onScroll, observer, frames = [];
    const mk = (r, fixed) => ({ classes: new Set(), getBoundingClientRect: () => fixed || !r.height ? r : rect(r.top - y, r.bottom - y, r.left, r.right),
        classList: { toggle(c, on) { on ? this.o.classes.add(c) : this.o.classes.delete(c); } } });
    const wire = e => { e.classList.o = e; return e; };
    const dock = wire(mk(dockHeight ? rect(930, 930 + dockHeight) : rect(0, 0, 0, 0))), nav = wire(mk(rect(0, 98), true));
    const cardEls = cards.map(c => wire(mk(c))), els = { 'corner-dock': dock, 'app-header': nav, 'feature-menu-grid': { querySelectorAll: () => cardEls } };
    const document = { readyState: 'complete', body: {}, getElementById: id => els[id] || null, addEventListener() {} };
    const window = { innerHeight: 780, addEventListener: (t, f) => { if (t === 'scroll') onScroll = f; } };
    vm.runInNewContext(read('js/corner-dock.js'), { window, document, console, requestAnimationFrame: f => { frames.push(f); return 1; },
        MutationObserver: class { constructor(f) { observer = f; } observe() {} } });
    return { dock, scroll(v) { y = v; onScroll(); frames.splice(0).forEach(f => f()); }, addBanner(r) { els['dsg-banner'] = wire(mk(r, true)); observer(); return els['dsg-banner']; } };
}
test('主頁一打開，按鈕排在選單下面那一列，不浮在卡片上', () => {
    const p = page(); assert.ok(!p.dock.classes.has('is-floating'));
    p.scroll(300); assert.ok(!p.dock.classes.has('is-floating'), '那一列還看得到，就留在原位');
});
test('捲過選單後按鈕浮回右下角，回主頁又收回去', () => {
    const p = page(); p.scroll(990 - 98 - 10); assert.ok(p.dock.classes.has('is-floating'));
    p.scroll(0); assert.ok(!p.dock.classes.has('is-floating'));
});
test('備份提醒卡壓到選單時先不出現，捲過去才出現', () => {
    const p = page(), b = p.addBanner(rect(500, 700, 16, 374));
    assert.ok(b.classes.has('is-waiting'), '一插入就要先收起來，不可以閃一下');
    p.scroll(450); assert.ok(b.classes.has('is-waiting'), '不可以改成蓋住那一列按鈕');
    p.scroll(900); assert.ok(!b.classes.has('is-waiting'));
});
test('大螢幕沒有壓到卡片時，提醒卡照舊馬上出現', () => {
    const p = page({ dockHeight: 0, cards: [rect(450, 530, 0, 1340)] }), b = p.addBanner(rect(800, 990, 900, 1340));
    assert.ok(!b.classes.has('is-waiting')); assert.ok(!p.dock.classes.has('is-floating'));
});
test('網頁有預留位置，兩顆按鈕都放在裡面', () => {
    const dock = html.match(/<div id="corner-dock"[\s\S]*?<\/div>/)[0];
    assert.ok(dock.includes('id="pwaManualUpdateBtn"')); assert.equal(html.split('id="pwaManualUpdateBtn"').length, 2);
    assert.ok(html.indexOf('id="feature-menu-grid"') < html.indexOf('id="corner-dock"') && html.indexOf('id="corner-dock"') < html.indexOf('id="students-section"'));
    assert.match(read('js/sync-status-indicator.js'), /\(document\.getElementById\('corner-dock'\) \|\| document\.body\)\.appendChild\(btn\)/, '舊版主頁面沒有這一列時要放回 body');
    assert.match(html, /src="\.?\/?js\/corner-dock\.js\?v=/); assert.ok(read('sw.js').includes("'./js/corner-dock.js'"));
});
test('提醒卡只是藏起來，不改變版面高度（以前出現時會把按鈕推走）', () => {
    const c = read('css/rwd-breakpoints.css'); const rule = c.match(/\.dsg-banner\.is-waiting\s*\{([^}]*)\}/)[1];
    assert.match(rule, /visibility:\s*hidden/); assert.ok(!/position|display/.test(rule));
});
test('計時器在手機和平板上，按鈕和欄位至少 44px 高', () => {
    assert.match(read('css/rwd-breakpoints.css'), /@media \(max-width: 640px\), \(pointer: coarse\) \{\s*#timer-section[^{]*\{\s*min-height: 44px/);
});
console.log(`pass: ${pass}`);
