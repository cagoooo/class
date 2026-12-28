// 產生 css/tailwind.css：把網站用得到的 Tailwind 樣式先做成一個小檔案。
//
// 以前主頁面載入 cdn.tailwindcss.com（約 124KB 的即時編譯工具），下載完、在瀏覽器裡編譯完才看得到畫面，
// 慢網路加舊手機第一次開要白畫面約 19 秒（2026-12-28 模擬量測）。改成這裡先編好，瀏覽器直接用。
//
// 改了網頁或 js 裡的 Tailwind 樣式名（class）之後執行：node scripts/build-tailwind.cjs
// 部署時會用 --check 再產生一次比對，忘記重做就會停下來，不會讓少了樣式的網頁上線。
//
// 版本固定 3.4.17：和原本 CDN 給的版本相同，畫面才會一模一樣。
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawnSync } = require('node:child_process');

const VERSION = '3.4.17';
const ROOT = path.resolve(__dirname, '..'), OUT = path.join(ROOT, 'css', 'tailwind.css');
// 執行時才拼出來的樣式名，掃描檔案掃不到，要列在這裡。目前只有對話學堂的四個關卡分頁籤
// （js/dialogue-school.js 的 TABS[].color）；scripts/test-tailwind-css.cjs 會檢查有沒有漏列。
const DYNAMIC = ['blue', 'green', 'orange', 'red'].flatMap(c => [`data-[on=1]:bg-${c}-100`, `data-[on=1]:border-${c}-400`, `data-[on=1]:text-${c}-700`]);

function build(target) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'class-tailwind-'));
    const slash = p => p.split(path.sep).join('/');
    try {
        fs.writeFileSync(path.join(dir, 'in.css'), '@tailwind base;\n@tailwind components;\n@tailwind utilities;\n');
        fs.writeFileSync(path.join(dir, 'config.cjs'), 'module.exports = ' + JSON.stringify({
            darkMode: 'class',      // 深色模式跟著 .dark（theme-toggle.js），不跟作業系統
            content: [slash(path.join(ROOT, 'classnew.html')), slash(path.join(ROOT, 'js')) + '/*.js'],
            safelist: DYNAMIC
        }));
        // 不加 --minify：壓縮會把半透明顏色換算成 hsla 並四捨五入，和原本差一點點；GitHub Pages 會 gzip，大小差不多
        const run = spawnSync(`npx --yes tailwindcss@${VERSION} -c config.cjs -i in.css -o out.css`, { cwd: dir, encoding: 'utf8', shell: true, timeout: 120000 });
        const file = path.join(dir, 'out.css');
        if (run.status !== 0 || !fs.existsSync(file)) return { error: (run.stderr || run.stdout || String(run.error || '沒有輸出')).trim().slice(-600) };
        const css = `/* 由 scripts/build-tailwind.cjs 產生（Tailwind ${VERSION}），不要手改 */\n` + fs.readFileSync(file, 'utf8').trim() + '\n';
        if (target) fs.writeFileSync(target, css);
        return { css };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }   // 只清自己剛建立的暫存資料夾
}

if (require.main === module) {
    const check = process.argv.includes('--check');
    const { css, error } = build(check ? null : OUT);
    if (error) {
        // 檢查時下載不到工具（npm 暫時連不上）不擋上線：網站用的是已經提交的 css，照樣能用
        console.error((check ? '::warning::這次沒辦法檢查 css/tailwind.css：' : 'Tailwind 產生失敗：\n') + error);
        process.exit(check ? 0 : 1);
    }
    if (check) {
        const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n') : '';
        if (now !== css) { console.error('css/tailwind.css 不是最新的，請執行 node scripts/build-tailwind.cjs 再提交'); process.exit(1); }
        console.log('css/tailwind.css 是最新的');
    } else console.log(`已產生 css/tailwind.css（${(css.length / 1024).toFixed(1)} KB）`);
}
module.exports = { DYNAMIC, VERSION };
