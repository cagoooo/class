// 檢查：所有 AudioContext.resume() 呼叫都要接住被拒絕的 Promise（v3.76.5）
// Safari 在音訊裝置忙碌時 resume() 會被拒絕為「Failed to start the audio device」，
// 只用 try/catch 接不到（那是非同步的拒絕），會變成未處理錯誤並誤報到 Google Chat。
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.resolve(__dirname, '..');
const files = ['classnew.html'];
for (const f of fs.readdirSync(path.join(root, 'js'))) {
    if (f.endsWith('.js')) files.push('js/' + f);
}

let checked = 0;
for (const rel of files) {
    const lines = fs.readFileSync(path.join(root, rel), 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
        if (!/\.resume\(\)/.test(line)) return;
        if (/^\s*(\/\/|\*)/.test(line)) return;               // 註解行
        const awaited = /await\s+[\w.]+\.resume\(\)/.test(line);  // 外面有 try/catch 的 await 可接住
        const caught = /Promise\.resolve\([\w.]+\.resume\(\)\)\.catch\(/.test(line);
        assert.ok(awaited || caught, `${rel}:${i + 1} 的 resume() 沒有接住被拒絕的 Promise：${line.trim()}`);
        checked++;
    });
}
assert.ok(checked >= 7, '應該至少檢查到 7 處 resume()，實際 ' + checked);
console.log(`PASS 所有 ${checked} 處 AudioContext.resume() 都有接住拒絕`);
