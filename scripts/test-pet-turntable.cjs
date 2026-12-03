// v3.76.0 寵物左右轉動：檢查 30 種 × 4 階段的轉動長條圖都在、尺寸正確，前端網址與拖曳保護都還在。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('PASS', name); };

const src = fs.readFileSync('js/class-pets.js', 'utf8');
const kinds = Object.keys(Function('return ' + src.match(/const pets = (\{[^\n]+\});/)[1])());
const stages = ['baby', 'junior', 'grown', 'glory'];
const dir = 'assets/pets/turntable';

function webpSize(file) {
    const b = fs.readFileSync(file);
    assert.equal(b.toString('ascii', 0, 4), 'RIFF', file + ' 不是 WebP');
    const chunk = b.toString('ascii', 12, 16);
    if (chunk === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
    if (chunk === 'VP8L') { const bits = b.readUInt32LE(21); return [1 + (bits & 0x3fff), 1 + ((bits >> 14) & 0x3fff)]; }
    if (chunk === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
    throw new Error('無法判讀 ' + file);
}

check('30 種寵物', () => assert.equal(kinds.length, 30));
check('每種每階段都有 12 格轉動長條圖（4320×405）', () => {
    for (const kind of kinds) for (const stage of stages) {
        const file = path.join(dir, `${kind}-${stage}.webp`);
        assert.ok(fs.existsSync(file), '缺少 ' + file);
        assert.deepEqual(webpSize(file), [4320, 405], file);
    }
});
check('長條圖總大小合理（只在拖曳時才下載單張）', () => {
    for (const f of fs.readdirSync(dir)) assert.ok(fs.statSync(path.join(dir, f)).size < 400 * 1024, f + ' 太大');
});
check('前端轉動網址：assets/pets/turntable/{種類}-{階段}.webp，帶版本號', () => {
    assert.match(src, /const turnBase = assetBase\.replace\(\/rendered\\\/\$\/, 'turntable\/'\);/);
    assert.match(src, /turnBase \+ kind \+ '-' \+ look \+ '\.webp\?v=' \+ PET_TURN_REV/);
    assert.match(src, /TURN_FRAMES = 12/);
});
check('拖曳後不觸發點一下，蛋不能轉、上下仍可捲動', () => {
    assert.match(src, /if \(justTurned\) \{ justTurned = false; return; \}/);
    assert.match(src, /if \(!egg\) enableTurntable\(/);
    assert.match(src, /touchAction = 'pan-y'/);
    assert.match(src, /picture\.draggable = false/);
});
check('轉動圖層的樣式寫在元素上（舊版 css 配新版 js 也能用）', () => {
    assert.match(src, /Object\.assign\(layer\.style, \{ position: 'absolute'/);
});
check('網站發布清單包含 assets 資料夾', () => {
    assert.match(fs.readFileSync('scripts/build-site.cjs', 'utf8'), /'assets'/);
});
console.log(passed + ' checks passed');
