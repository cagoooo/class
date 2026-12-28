/**
 * 角落浮動元件不擋選單（v3.79.0）
 *
 * 主頁的功能選單在手機上比一個畫面長，右下角的「一鍵更新」、雲端同步圖示和備份提醒卡會壓在功能卡片上。
 * 1. 兩顆按鈕：手機上平常排在選單下面預留的一列（#corner-dock），那一列捲到看不見了才浮到右下角。
 *    位置是一開始就留好的，切換時版面不會移動；電腦版沒有這一列，照舊浮在右下角。
 * 2. 備份提醒卡：會壓到功能卡片（或那一列按鈕）時先藏起來，點進任何功能、捲過選單就出現。
 *    不改成排進頁面裡：以前那樣做，出現的瞬間會把老師正要按的按鈕往下推走。
 */
(function () {
    'use strict';
    const $ = (id) => document.getElementById(id);
    const hit = (a, b) => a.width > 0 && b.width > 0 && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    let queued = false;

    function update() {
        queued = false;
        const dock = $('corner-dock'), menu = $('feature-menu-grid');
        if (!dock || !menu) return;
        const header = $('app-header'), headerBottom = header ? header.getBoundingClientRect().bottom : 0;
        const row = dock.getBoundingClientRect(), hasRow = row.height > 0;
        // 點進功能時，功能標題會停在標題列下方 20px，那一列剛好露出一小截，也算看不見
        dock.classList.toggle('is-floating', hasRow && row.bottom < headerBottom + 24);
        const banner = $('dsg-banner');
        if (!banner) return;
        const box = banner.getBoundingClientRect();
        const covers = Array.from(menu.querySelectorAll('button')).some((card) => {
            const r = card.getBoundingClientRect();
            return r.bottom > headerBottom && hit(box, r);
        });
        banner.classList.toggle('is-waiting', covers || (hasRow && row.bottom >= headerBottom + 24 && hit(box, row)));
    }
    function queue() {
        if (queued) return;
        queued = true;
        requestAnimationFrame(update);
    }

    function init() {
        const dock = $('corner-dock');
        if (!dock) return;      // 舊版主頁面沒有這一列
        window.addEventListener('scroll', queue, { passive: true });
        window.addEventListener('resize', queue);
        window.addEventListener('load', queue);
        // 提醒卡一插進頁面就先判斷（在畫出來之前），不會閃一下
        const host = $('students-section')?.parentElement || document.body;
        new MutationObserver(update).observe(host, { childList: true });
        update();
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
