// 座位表設定缺欄位時要能補齊（2026-12-02 17:38 讀 layout['0-0'] 當掉）
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const src = fs.readFileSync(__dirname + '/../js/ui-enhancement.js', 'utf8');
const m = src.match(/function normalizeSeatingConfig\(value\) \{[\s\S]*?\r?\n    \}/);
assert.ok(m, '找不到 normalizeSeatingConfig');
const ctx = {};
vm.runInNewContext(m[0] + '\nthis.f = normalizeSeatingConfig;', ctx);
const f = ctx.f;
const js = v => JSON.stringify(v);
assert.equal(js(f({ rows: 5, cols: 4 })), js({ rows: 5, cols: 4, layout: {} }), '只有行列數要補 layout');
assert.equal(js(f({})), js({ rows: 6, cols: 6, layout: {} }), '空物件補預設');
assert.equal(js(f(null)), js({ rows: 6, cols: 6, layout: {} }), 'null 補預設');
assert.equal(js(f({ rows: '3', cols: 99, layout: [] })), js({ rows: 3, cols: 10, layout: {} }), '字串與超出範圍要修正、陣列 layout 換成物件');
assert.equal(js(f({ rows: 2, cols: 2, layout: { '0-0': 7 } }).layout), js({ '0-0': 7 }), '原本的座位要保留');
assert.ok(/seatingConfig = normalizeSeatingConfig\(JSON\.parse\(saved\)\)/.test(src), '載入座位表時要先補齊');
console.log('PASS 座位表設定缺欄位時補齊：5 項');
