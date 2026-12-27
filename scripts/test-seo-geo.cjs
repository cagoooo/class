'use strict';
// SEO 與 GEO 資產守門：確認 index.html、classnew.html、llms.txt、sitemap.xml
// 的結構化資料、AI 爬蟲白名單、canonical、雙向連結與發布清單齊全，且沒有誤植學校名。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT_FILES } = require('./build-site.cjs');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let passed = 0;
function test(name, fn) {
    fn();
    console.log('PASS', name);
    passed++;
}

test('發布清單包含 llms.txt 與 sitemap.xml', () => {
    assert.ok(ROOT_FILES.includes('llms.txt'), 'ROOT_FILES 缺少 llms.txt');
    assert.ok(ROOT_FILES.includes('sitemap.xml'), 'ROOT_FILES 缺少 sitemap.xml');
});

test('index.html 具備完整 SEO meta、AI 爬蟲白名單與 JSON-LD', () => {
    const html = read('index.html');
    assert.match(html, /<link rel="canonical" href="https:\/\/cagoooo\.github\.io\/class\/">/);
    assert.match(html, /OAI-SearchBot/);
    assert.match(html, /PerplexityBot/);
    assert.match(html, /ClaudeBot/);
    assert.match(html, /Google-Extended/);
    assert.match(html, /https:\/\/cagoooo\.github\.io\/Akai\/tool\/10\//);
    assert.match(html, /https:\/\/cagoooo\.github\.io\/Akai\/blog\/class-helper-10-daily-routine\//);

    const ldMatch = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    assert.ok(ldMatch, 'index.html 缺少 JSON-LD');
    const ld = JSON.parse(ldMatch[1]);
    const graph = ld['@graph'] || [];
    const app = graph.find((n) => n['@type'] === 'WebApplication');
    const faq = graph.find((n) => n['@type'] === 'FAQPage');
    assert.ok(app, 'JSON-LD 缺少 WebApplication');
    assert.equal(app.url, 'https://cagoooo.github.io/class/');
    assert.equal(app.author && app.author.url, 'https://cagoooo.github.io/Akai/');
    assert.ok(faq && Array.isArray(faq.mainEntity) && faq.mainEntity.length >= 6, 'JSON-LD 至少應包含 6 題 FAQ');
    for (const item of faq.mainEntity) {
        assert.ok(html.includes(item.name), '頁面可見區缺少對應 FAQ 標題：' + item.name);
    }
});

test('classnew.html 指定 canonical 指向根目錄並保留雙向連結', () => {
    const html = read('classnew.html');
    assert.match(html, /<link rel="canonical" href="https:\/\/cagoooo\.github\.io\/class\/">/);
    assert.match(html, /https:\/\/cagoooo\.github\.io\/Akai\/tool\/10\//);
    assert.match(html, /https:\/\/cagoooo\.github\.io\/Akai\/blog\/class-helper-10-daily-routine\//);
    assert.match(html, /https:\/\/cagoooo\.github\.io\/Akai\//);
});

test('llms.txt 與 sitemap.xml 內容有效且無誤植學校名', () => {
    const llms = read('llms.txt');
    const sitemap = read('sitemap.xml');
    assert.match(llms, /https:\/\/cagoooo\.github\.io\/class\//);
    assert.match(llms, /https:\/\/cagoooo\.github\.io\/Akai\/tool\/10\//);
    assert.match(llms, /https:\/\/cagoooo\.github\.io\/Akai\/blog\/class-helper-10-daily-routine\//);
    assert.match(llms, /桃園市龍潭區石門國民小學/);
    assert.match(sitemap, /<loc>https:\/\/cagoooo\.github\.io\/class\/<\/loc>/);
    for (const rel of ['index.html', 'classnew.html', 'llms.txt', 'sitemap.xml']) {
        assert.ok(!read(rel).includes('\u65b0\u660e'), rel + ' 不得誤植學校名稱');
    }
});

console.log(passed + ' seo-geo checks passed');
