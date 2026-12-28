/* 班級識別與次要管理操作；不改動班級資料。 */
(function () {
    'use strict';
    function init() {
        function refreshContext() {
            const name = window.ClassProfiles?.currentProfile()?.name || '預設班級';
            document.querySelectorAll('.section').forEach(section => {
                const heading = section.querySelector('h2');
                if (!heading || section.id === 'calm-section') return;   // 靜心歌單跟著老師，不分班級
                let badge = section.querySelector('.class-context');
                if (!badge) {
                    badge = document.createElement('p');
                    badge.className = 'class-context';
                    heading.after(badge);
                }
                badge.textContent = `目前班級：${name}`;
            });
        }
        refreshContext();
        const show = window.showSection;
        window.showSection = function (...args) {
            const result = show.apply(this, args);
            refreshContext();
            return result;
        };
        const nameNode = document.getElementById('cs-current-name');
        if (nameNode) new MutationObserver(refreshContext).observe(nameNode, { childList: true, subtree: true });

        function tidyActions(root) {
            root.querySelectorAll('button[onclick]').forEach(button => {
                if (button.closest('.class-management-action')) return;
                const action = button.getAttribute('onclick');
                // 選單裡的字要短（和「刪除學生」一樣四個字），打開選單時才不會把旁邊的姓名擠成直排
                const label = /^showStudentEditor\(/.test(action) ? '修改資料'
                    : /^removeStudent\(/.test(action) ? '刪除學生'
                    : /^removeNotebook\(/.test(action) ? '刪除此事項'
                    : '';
                if (!label) return;
                // 同一列的多個操作收進同一個「管理」選單
                let menu = button.parentElement && button.parentElement.querySelector(':scope > details.class-management-action');
                if (!menu) {
                    menu = document.createElement('details');
                    menu.className = 'class-management-action';
                    const summary = document.createElement('summary');
                    summary.textContent = '管理';
                    menu.append(summary);
                    button.before(menu);
                }
                button.textContent = label;
                // 「修改資料」沿用按鈕原本比較完整的說明（修改姓名或座號）
                button.setAttribute('aria-label', label === '修改資料' ? (button.getAttribute('title') || label) : label);
                menu.append(button);
            });
        }
        // 作業列表用列內的「改名／刪除」小按鈕（刪除前會再確認），不收進會撐高整列的管理選單
        ['studentsList', 'notebookList'].forEach(id => {
            const root = document.getElementById(id);
            if (!root) return;
            tidyActions(root);
            new MutationObserver(() => tidyActions(root)).observe(root, { childList: true, subtree: true });
        });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
