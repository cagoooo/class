// 第一次打開要快：頁首不可以再有「下載完才看得到畫面」的外部檔案（v3.79.0）
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { DYNAMIC } = require('./build-tailwind.cjs');
const root = path.resolve(__dirname, '..'), read = f => fs.readFileSync(path.join(root, f), 'utf8');
const html = read('classnew.html'), css = read('css/tailwind.css'), head = html.slice(0, html.indexOf('</head>'));
let pass = 0; const test = (name, fn) => { fn(); pass++; console.log('PASS ' + name); };

test('不再載入即時編譯的 Tailwind，改用自己的樣式檔', () => {
    assert.ok(!/cdn\.tailwindcss\.com/.test(html));
    assert.match(head, /<link rel="stylesheet" href="css\/tailwind\.css\?v=[\d.]+"/);
    assert.ok(read('sw.js').includes("'./css/tailwind.css'"), '離線也要有樣式');
});
test('樣式檔排在頁首所有樣式之後（順序決定誰蓋過誰）', () => {
    const at = head.indexOf('href="css/tailwind.css');
    assert.ok(at > head.lastIndexOf('</style>') && at > head.lastIndexOf('rel="stylesheet" href="css/skeleton.css'));
    assert.ok(!/rel="stylesheet"/.test(head.slice(at + 10)));
});
test('頁首沒有會擋住畫面的外部網站檔案', () => {
    assert.ok(!/@import\s+url\(['"]?https?:/.test(html), '字型不可用 @import，會擋住畫面');
    for (const tag of head.replace(/<!--[\s\S]*?-->/g, '').match(/<(script|link)\b[^>]*>/g)) {
        if (!/(src|href)="https?:/.test(tag) || /rel="(preconnect|canonical)"/.test(tag)) continue;
        assert.ok(/\bmedia="print"/.test(tag) && /onload="this\.media='all'"/.test(tag), '會擋住畫面：' + tag);
    }
});
test('Firebase 五個檔案順序不變，而且在第一支用到它的程式之前', () => {
    const order = ['app', 'auth', 'firestore', 'functions', 'app-check'].map(n => html.indexOf(`firebasejs/9.22.0/firebase-${n}-compat.js`));
    assert.ok(order.every((v, i) => v > 0 && (!i || v > order[i - 1])));
    assert.ok(order[0] > html.indexOf('<body'));
    assert.ok(order[4] < html.indexOf('src="js/skeleton.js') && order[4] < html.indexOf('src="js/error-handler.js'));
});
test('執行時才拼出來的樣式名都有列進清單，也真的在樣式檔裡', () => {
    const esc = c => '.' + c.replace(/[^\w-]/g, m => '\\' + m);
    for (const c of DYNAMIC) assert.ok(css.includes(esc(c)), '樣式檔少了 ' + c);
    const src = ['classnew.html', ...fs.readdirSync(path.join(root, 'js')).filter(f => f.endsWith('.js')).map(f => 'js/' + f)];
    const found = [];
    for (const f of src) for (const m of read(f).matchAll(/([\w:\[\]=-]+)-\$\{([^}]+)\}-(\d{2,3})\b/g)) found.push([f, m[1], m[2], m[3]]);
    const colors = [...read('js/dialogue-school.js').match(/const TABS = \[[\s\S]*?\];/)[0].matchAll(/color: '(\w+)'/g)].map(m => m[1]);
    assert.equal(colors.length, 4);
    for (const [f, pre, expr, n] of found) {
        assert.ok(f === 'js/dialogue-school.js' && expr === 't.color', `${f} 用拼的組出樣式名 ${pre}-\${${expr}}-${n}，請加進 build-tailwind.cjs 的 DYNAMIC`);
        for (const c of colors) assert.ok(DYNAMIC.includes(`${pre}-${c}-${n}`), `DYNAMIC 少了 ${pre}-${c}-${n}`);
    }
    assert.ok(found.length >= 3);
});
test('網路慢、名單還沒畫好時要說明正在載入，不可以是空白', () => {
    assert.match(html, /<div id="studentsList"[^>]*>[\s\S]{0,200}<p class="boot-note">[^<]*載入中/);
    assert.match(head, /classList\.add\('is-booting'\)[\s\S]{0,120}DOMContentLoaded[\s\S]{0,80}classList\.remove\('is-booting'\)/);
    assert.match(read('css/rwd-breakpoints.css'), /\.is-booting #app-header::after/);
});
test('部署前會重新產生一次比對', () => {
    assert.match(read('.github/workflows/deploy.yml'), /node scripts\/build-tailwind\.cjs --check/);
});
console.log(`pass: ${pass}`);
