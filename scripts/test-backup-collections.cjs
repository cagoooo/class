'use strict';
// 每日備份改成「列名單匯出」後，漏列一個集合名稱就不會備份；這裡從程式與規則裡把名稱找出來比對。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { BACKUP_COLLECTIONS, NOT_BACKED_UP, backupCollectionIds } = require('../functions/backup-collections.js');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const listed = new Set([...BACKUP_COLLECTIONS, ...NOT_BACKED_UP]);
const found = new Map();

const jsFiles = ['js', 'functions'].flatMap((dir) => fs.readdirSync(path.join(root, dir))
  .filter((f) => f.endsWith('.js')).map((f) => `${dir}/${f}`));
for (const file of [...jsFiles, 'classnew.html', 'pets.html']) {
  for (const m of read(file).matchAll(/\.collection(?:Group)?\(\s*'([A-Za-z_]+)'/g)) found.set(m[1], file);
}
// 規則裡的路徑（含剛好學）：match /集合/{id}
for (const line of read('firestore.rules').split(/\r?\n/)) {
  const m = line.match(/^\s*match\s+\/(\S+)/);
  if (!m || m[1].startsWith('databases')) continue;
  const seg = m[1].split('/');
  seg.forEach((s, i) => { if (i % 2 === 0 && /^[A-Za-z_]+$/.test(s)) found.set(s, 'firestore.rules'); });
}

assert(found.size > 10, '沒有掃到集合名稱，掃描方式可能壞了');
const missing = [...found].filter(([id]) => !listed.has(id) && id !== 'data');
assert.deepStrictEqual(missing, [], `這些集合沒有列入備份清單：${JSON.stringify(missing)}`);

assert(!BACKUP_COLLECTIONS.some((id) => NOT_BACKED_UP.includes(id)), '不備份的集合不可同時在備份清單');
assert(backupCollectionIds(['brandNew', '_usageEvents']).includes('brandNew'), '新的最上層集合要自動納入');
assert(!backupCollectionIds(['_usageEvents', '_usageRateLimits']).some((id) => NOT_BACKED_UP.includes(id)));
assert(BACKUP_COLLECTIONS.length <= 100, '集合名稱太多');
assert(/collectionIds: backupCollectionIds\(rootIds\)/.test(read('functions/index.js')), '備份函式要使用清單');
console.log(`✅ 備份清單涵蓋掃到的 ${found.size} 個集合名稱`);
