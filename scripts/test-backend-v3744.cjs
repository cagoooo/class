// 全站檢測「其餘發現」第六批：戰報、後台分析、部署防呆（v3.74.4＋2026-12-25 後台分段串流升級）
const fs = require('node:fs'), assert = require('node:assert/strict');
const {
    selectDigestEvents,
    readAllPages,
    streamAllPages,
    splitDayRangesDesc,
    readAnalyticsByRanges,
    digestCutoffMs,
} = require('../functions/digest-summary');

const pending = [];
let passed = 0;
function test(name, fn) {
    const r = fn();
    if (r && typeof r.then === 'function') pending.push(r.then(() => { console.log('PASS', name); passed++; }));
    else { console.log('PASS', name); passed++; }
}
const at = iso => ({ toMillis: () => Date.parse(iso) });

test('戰報 21:00 的切點是台北時間', () => {
    assert.equal(new Date(digestCutoffMs('2026-11-24')).toISOString(), '2026-11-24T13:00:00.000Z');
});

test('戰報算「昨天 21:00 以後＋今天 21:00 以前」：以前 21:00 以後的事件哪一天都不會出現', () => {
    const yesterday = [
        { type: 'login', createdAt: at('2026-11-23T20:59:00+08:00'), _documentId: 'y1' },   // 昨天的戰報已經算過
        { type: 'login', createdAt: at('2026-11-23T21:30:00+08:00'), _documentId: 'y2' },   // 以前漏掉的
        { type: 'error', ts: '2026-11-23T23:10:00+08:00', _documentId: 'y3' },               // 沒有寫入時間就看 ts
        { type: 'feature_summary', createdAt: at('2026-11-23T22:00:00+08:00'), _documentId: 'fs_y' },   // 累計型：不跨日
        { type: 'class_upgrade', createdAt: at('2026-11-23T22:00:00+08:00'), _documentId: 'upg_a_b' },
    ];
    const today = [
        { type: 'login', createdAt: at('2026-11-24T08:00:00+08:00'), _documentId: 't1' },
        { type: 'login', createdAt: at('2026-11-24T21:00:30+08:00'), _documentId: 't2' },   // 送出後才寫入：算到明天
        { type: 'feature_summary', createdAt: at('2026-11-24T21:30:00+08:00'), _documentId: 'fs_t' },
        { type: 'login', _documentId: 't3' },                                                // 看不出時間：算今天
    ];
    const picked = selectDigestEvents(today, yesterday, '2026-11-24', '2026-11-23').map(e => e._documentId);
    assert.deepEqual(picked.sort(), ['fs_t', 't1', 't3', 'y2', 'y3']);
});

test('分頁讀完查詢：超過一頁會接著讀，到上限才標示截斷', async () => {
    const all = Array.from({ length: 2500 }, (_, i) => ({ id: 'd' + i }));
    const makeQuery = (start = 0, size = Infinity) => ({
        limit: n => makeQuery(start, n),
        startAfter: last => makeQuery(all.indexOf(last) + 1, size),
        get: async () => { const docs = all.slice(start, start + size); return { docs, size: docs.length }; },
    });
    const full = await readAllPages(makeQuery(), 1000, 10000);
    assert.equal(full.docs.length, 2500); assert.equal(full.truncated, false);
    const cut = await readAllPages(makeQuery(), 1000, 2000);
    assert.equal(cut.docs.length, 2000); assert.equal(cut.truncated, true);
});

test('日期區間切分：由新到舊、不重疊、不缺漏，跨年與邊界正確', () => {
    const ranges = splitDayRangesDesc('2026-11-25', '2026-12-25', 5);
    assert.deepEqual(ranges, [
        ['2026-12-21', '2026-12-25'],
        ['2026-12-16', '2026-12-20'],
        ['2026-12-11', '2026-12-15'],
        ['2026-12-06', '2026-12-10'],
        ['2026-12-01', '2026-12-05'],
        ['2026-11-26', '2026-11-30'],
        ['2026-11-25', '2026-11-25'],
    ]);
    assert.deepEqual(splitDayRangesDesc('2026-12-28', '2027-01-03', 4), [
        ['2026-12-31', '2027-01-03'],
        ['2026-12-28', '2026-12-30'],
    ]);
    assert.deepEqual(splitDayRangesDesc('2026-12-25', '2026-12-25', 5), [['2026-12-25', '2026-12-25']]);
    assert.deepEqual(splitDayRangesDesc('2026-12-26', '2026-12-25', 5), []);
});

test('串流分頁讀取：不把文件存陣列，且 max 非 pageSize 倍數時正確判斷截斷', async () => {
    const all = Array.from({ length: 2200 }, (_, i) => ({ id: 'd' + i }));
    const makeQuery = (start = 0, size = Infinity) => ({
        limit: n => makeQuery(start, n),
        startAfter: last => makeQuery(all.indexOf(last) + 1, size),
        get: async () => { const docs = all.slice(start, start + size); return { docs, size: docs.length }; },
    });
    let seen = 0;
    const ok = await streamAllPages(makeQuery(), () => { seen++; }, 1000, 2500);
    assert.equal(seen, 2200); assert.equal(ok.count, 2200); assert.equal(ok.truncated, false);
    let seenCut = 0;
    const cut = await streamAllPages(makeQuery(), () => { seenCut++; }, 1000, 1500);
    assert.equal(seenCut, 1500); assert.equal(cut.count, 1500); assert.equal(cut.truncated, true);
});

test('後台分析分段串流：多段合併正確、排除非系統錯誤，且撞上限時優先保留最新日期', async () => {
    const dataset = [
        // 最舊段（12/01..12/05）：3 筆
        { day: '2026-12-01', uid: 'T1', type: 'feature_summary', stats: { pets: 5 } },
        { day: '2026-12-02', uid: 'T1', type: 'error', message: 'Boom', ts: '2026-12-02T01:00:00Z', app: 'class', url: 'https://cagoooo.github.io/class/' },
        { day: '2026-12-03', uid: 'S1', type: 'error', app: 'akailao', context: 'student-join-classroom-not-exists', message: '學生輸入的教室代碼「abc」查無開啟中的教室' },
        // 中間段（12/06..12/10）：2 筆
        { day: '2026-12-08', uid: 'T2', type: 'error', message: 'Boom', ts: '2026-12-08T05:00:00Z', app: 'class', url: 'https://cagoooo.github.io/class/' },
        { day: '2026-12-09', uid: 'T2', type: 'sync_conflict', message: '雲端同步衝突' },
        // 最新段（12/11..12/15）：3 筆
        { day: '2026-12-14', uid: 'T3', type: 'feature_summary', stats: { '班級寵物': 7, '加扣分': 10 } },
        { day: '2026-12-15', uid: 'T3', type: 'error', message: 'Boom', ts: '2026-12-15T09:00:00Z', app: 'class', url: 'https://cagoooo.github.io/class/' },
        { day: '2026-12-15', uid: 'T4', type: 'login' },
    ];
    const buildRangeQuery = (fromDay, toDay) => {
        const subset = dataset
            .filter(d => d.day >= fromDay && d.day <= toDay)
            .sort((a, b) => (b.day > a.day ? 1 : b.day < a.day ? -1 : 0))
            .map((d, idx) => ({ id: fromDay + '-' + idx, data: () => d }));
        const makeQ = (start = 0, size = Infinity) => ({
            limit: n => makeQ(start, n),
            startAfter: last => makeQ(subset.indexOf(last) + 1, size),
            get: async () => { const docs = subset.slice(start, start + size); return { docs, size: docs.length }; },
        });
        return makeQ();
    };

    // 1) 足夠上限：全部 8 筆讀完，跨段錯誤合併、寵物舊新名合併、學生打錯代碼與衝突不進錯誤清單
    const full = await readAnalyticsByRanges({
        sinceDay: '2026-12-01', endDay: '2026-12-15', chunkDays: 5, batchSize: 2, pageSize: 2, maxTotal: 100,
        buildRangeQuery,
    });
    assert.equal(full.totalEvents, 8);
    assert.equal(full.truncated, false);
    assert.deepEqual(full.featureTotals, { '班級寵物': 12, '加扣分': 10 });
    assert.deepEqual(Object.keys(full.errorMap), ['Boom']);
    assert.equal(full.errorMap.Boom.count, 3);
    assert.equal(full.errorMap.Boom.firstDay, '2026-12-02');
    assert.equal(full.errorMap.Boom.lastTs, '2026-12-15T09:00:00Z');
    assert.equal(Object.keys(full.errorMap.Boom.uids).length, 3);

    // 2) 撞上限（maxTotal = 5）：最新段(3) + 中間段(2) 完整保留，最舊段(3) 被截掉，絕不截掉最新日期
    const capped = await readAnalyticsByRanges({
        sinceDay: '2026-12-01', endDay: '2026-12-15', chunkDays: 5, batchSize: 2, pageSize: 2, maxTotal: 5,
        buildRangeQuery,
    });
    assert.equal(capped.totalEvents, 5);
    assert.equal(capped.truncated, true);
    assert.ok(capped.dayMap['2026-12-15'], '最新日期必須保留');
    assert.ok(capped.dayMap['2026-12-08'], '中間段必須保留');
    assert.equal(capped.dayMap['2026-12-01'], undefined, '超量時只截掉最舊區間');
});

test('雲端函式改用分頁與分段串流讀取，不再一次 limit 3000／20000', () => {
    const src = fs.readFileSync('functions/' + 'index.js', 'utf8');
    assert.doesNotMatch(src, /\.limit\(3000\)/);
    assert.doesNotMatch(src, /\.limit\(20000\)/);
    assert.match(src, /selectDigestEvents\(todayRead\.docs\.map\(toEvent\), yesterdayRead\.docs\.map\(toEvent\), day, yesterday\)/);
    assert.match(src, /readAnalyticsByRanges\(/);
    assert.match(src, /\.orderBy\('day', 'desc'\)/);
    assert.match(src, /\.select\(\.\.\.ANALYTICS_EVENT_FIELDS\)/);
    assert.match(src, /truncated: eventsRead\.truncated/);
});

test('部署防呆：本 repo 的 firebase.json 沒有資料庫規則區塊（規則正本在剛好學）；函式相依鎖定檔入庫', () => {
    const cfg = JSON.parse(fs.readFileSync('firebase.json', 'utf8'));
    assert.equal(cfg.firestore, undefined);
    assert.equal(cfg.functions[0].codebase, 'default');
    assert.match(fs.readFileSync('.gitignore', 'utf8'), /^!functions\/package-lock\.json$/m);
});

Promise.all(pending).then(() => console.log(passed + ' backend v3.74.4 checks passed'), e => { console.error(e); process.exit(1); });
