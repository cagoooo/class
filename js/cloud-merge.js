/**
 * 同步衝突的三方合併（純函式，不碰儲存與網路）。
 *
 * 比對「上次共同版本、本機、雲端」三份資料：只有一邊動過的內容直接採用，兩邊各自新增的紀錄都保留。
 * 成長值與金幣都由 pointsHistory 明細算出，明細以編號合併後自然正確；學生分數與小組分數是累計值，
 * 所以把兩邊各自的增減加總，而不是二選一。
 *
 * 只要有一處無法判斷（同一欄位兩邊改成不同內容、一邊刪除另一邊修改、位置式陣列兩邊都動過）就整份放棄，
 * 回傳 blocked 交給老師比較。寧可多問一次，也不猜老師要哪一邊。
 */
(function () {
    'use strict';
    const ADDITIVE = { students: 'points', groups: 'score' };
    /** 經營白板的公告文字、字體、活動、抽籤設定：兩邊改得不同時保留本機，不擋整份合併。 */
    const SCREEN_KEYS = ['boardNote', 'boardNoteStyle', 'boardActivity', 'boardLotteryCfg'];

    const blocked = path => Object.assign(Error('無法自動合併：' + path), { code: 'merge-blocked', path: path.split('.').slice(0, 2).join('.').slice(0, 60) });
    const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
    const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
    /** 一筆明細的時間（毫秒）：createdAtMs → 像時間戳的編號 → 可解析的 date／timestamp → 0 */
    function stampOf(r) {
        if (!r) return 0;
        const ms = Number(r.createdAtMs);
        if (Number.isFinite(ms) && ms > 0) return ms;
        const id = Number(r.id);
        if (Number.isFinite(id) && id > 1e12 && id < 1e14) return id;
        for (const f of ['timestamp', 'date']) {
            const t = Date.parse(r[f]);
            if (Number.isFinite(t)) return t;
        }
        return 0;
    }

    /** 明細清單要以編號對齊才能合併；同編號重複（舊資料）用出現順序區分。 */
    function keyed(list) {
        const seen = new Map(), items = new Map();
        for (const item of list) {
            const id = String(item.id ?? JSON.stringify(item));
            const n = seen.get(id) || 0;
            seen.set(id, n + 1);
            items.set(`${id}#${n}`, item);
        }
        return items;
    }

    const isPrimitive = v => v === null || ['string', 'number', 'boolean'].includes(typeof v);
    const SET_PATHS = new Set(['drawnStudentIds', 'brushChecked.ids']);
    /**
     * 數字或文字組成的清單（已抽出的學生、今天已潔牙的座號）當成「集合」合併（v3.74.2）：
     * 兩邊各自新增的都保留，任一邊刪掉的就刪掉。以前只要兩邊都改過，整班合併就放棄、要老師自己選。
     */
    function mergeSet(base, local, remote) {
        const k = v => typeof v + ':' + String(v);
        const b = new Set(base.map(k)), l = new Set(local.map(k)), r = new Set(remote.map(k));
        const keep = v => (l.has(k(v)) || !b.has(k(v))) && (r.has(k(v)) || !b.has(k(v)));
        const out = [], seen = new Set();
        for (const v of local.concat(remote)) {
            const key = k(v);
            if (seen.has(key) || !keep(v)) continue;
            if (!l.has(key) && !r.has(key)) continue;
            seen.add(key); out.push(v);
        }
        return out;
    }

    function mergeList(path, base, local, remote) {
        // 只有「順序不重要」的清單才能這樣合；座位表這類「第幾格是誰」的清單不猜，照舊交給老師
        if (SET_PATHS.has(path) && [base, local, remote].every(list => list.every(isPrimitive))) return mergeSet(base, local, remote);
        if (![base, local, remote].every(list => list.every(isObject))) throw blocked(path);
        const b = keyed(base), l = keyed(local), r = keyed(remote);
        const merged = new Map();
        for (const key of new Set([...l.keys(), ...r.keys()])) {
            const value = merge(path, b.get(key), l.get(key), r.get(key));
            if (value !== undefined) merged.set(key, value);
        }
        // 只有本機調整過順序時保留本機的排序；其餘以雲端為主，另一邊新增的接在後面
        const localLeads = same([...r.keys()].filter(k => b.has(k)), [...b.keys()].filter(k => r.has(k)));
        const [first, second] = localLeads ? [l, r] : [r, l];
        const order = [...new Set([...first.keys(), ...second.keys()])].filter(k => merged.has(k));
        const list = order.map(k => merged.get(k));
        // 明細依時間由新到舊；舊紀錄（例如全班分數重置的標記）沒有 createdAtMs 時，用時間戳格式的編號或日期代替，
        // 不會因為算成 0 就全部排到最後（v3.74.2）
        if (path === 'pointsHistory') list.sort((x, y) => stampOf(y) - stampOf(x));
        return list;
    }

    /**
     * 同一位學生的蛋在兩台各自孵化（共同版本還沒孵化）：寵物種類是隨機抽的，兩邊不同不代表老師改了什麼。
     * 採用比較早孵化的那一邊（看不出先後就用雲端），兩邊的孵化欄位對齊後再照常合併，不必整份停下來（2026-11-16 實際發生）。
     * 共同版本已經孵化過、兩邊又各自改成不同寵物，仍然放棄合併交給老師。
     */
    const HATCH = ['classPet', 'classPetRevealed', 'petHatchedAt'];
    function settleHatch(base, local, remote) {
        if (!(local.classPetRevealed === true && remote.classPetRevealed === true)) return [local, remote];
        if (isObject(base) && base.classPetRevealed === true) return [local, remote];
        const lt = Date.parse(local.petHatchedAt), rt = Date.parse(remote.petHatchedAt);
        const winner = Number.isFinite(lt) && (!Number.isFinite(rt) || lt < rt) ? local : remote;
        const pick = o => { const out = { ...o }; for (const k of HATCH) { if (Object.hasOwn(winner, k)) out[k] = winner[k]; else delete out[k]; } return out; };
        return [pick(local), pick(remote)];
    }

    /** 「最後修改時間」比大小：zh-TW 的 2026/11/19 11:35:55 或 ISO 字串都轉成補零數字串比較。 */
    const stampKey = v => typeof v === 'number' ? String(v).padStart(16, '0') : (String(v).match(/\d+/g) || []).map(n => n.padStart(4, '0')).join('');

    function merge(path, base, local, remote) {
        if (path === 'students' && isObject(local) && isObject(remote)) [local, remote] = settleHatch(base, local, remote);
        if (same(local, remote) || same(base, remote)) return local;
        if (same(base, local)) return remote;
        const [top, field, extra] = path.split('.');
        // 兩台把同一筆改成一樣的內容，只差在「最後修改時間」：其他欄位照常比對，這一欄採用較晚的時間。
        // 內容真的改得不一樣時，content 等欄位仍會擋下來交給老師（2026-11-19、11-20 家老師的聯絡簿實際發生）。
        if (field === 'updatedAt' && extra === undefined && typeof local === typeof remote && (typeof local === 'string' || typeof local === 'number')) {
            return stampKey(local) > stampKey(remote) ? local : remote;
        }
        if (ADDITIVE[top] === field && extra === undefined && typeof local === 'number' && typeof remote === 'number') {
            // 其中一邊歸零是重設分數，加總會讓分數活回來
            if (local === 0 || remote === 0) throw blocked(path);
            const start = Number(base) || 0;
            return start + (local - start) + (remote - start);
        }
        if (field === 'petMaxLevel' && typeof local === 'number' && typeof remote === 'number') return Math.max(local, remote);
        // 兩台裝置發現同一種寵物，只差在發現時間
        if (top === 'petSettings' && field === 'collection' && isObject(local) && isObject(remote) && extra !== undefined) return remote;
        if (Array.isArray(local) && Array.isArray(remote) && (base === undefined || base === null || Array.isArray(base))) {
            return mergeList(path, base || [], local, remote);
        }
        if (isObject(local) && isObject(remote) && (base === undefined || base === null || isObject(base))) {
            const out = {}, start = base || {};
            for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
                const value = merge(`${path}.${key}`, start[key], local[key], remote[key]);
                if (value !== undefined) out[key] = value;
            }
            return out;
        }
        throw blocked(path);
    }

    const parse = (key, text) => {
        if (text === null || text === undefined) return text;
        try { return JSON.parse(text); } catch { throw blocked(key); }
    };

    /**
     * 只記「今天」的資料（潔牙勾選表 {date, ids}）：網站只讀日期是今天的那份，舊日期的內容等於沒有。
     * 兩邊日期不同就採用日期較新的；同一天才把兩邊勾的座號合在一起。看不懂的一邊當成最舊。
     * 以前另一台把它清成空的、這台又勾了新的一天，整班合併就停下來（柏老師 11/23～11/25，v3.74.6）。
     */
    const DAILY_KEYS = ['brushChecked'];
    function mergeDaily(key, b, l, r) {
        const read = text => { try { const v = JSON.parse(text); return isObject(v) ? v : null; } catch { return null; } };
        const day = v => {
            const m = v && typeof v.date === 'string' ? v.date.match(/\d+/g) : null;
            return m && m.length === 3 ? m[0].padStart(4, '0') + m[1].padStart(2, '0') + m[2].padStart(2, '0') : '';
        };
        const L = read(l), R = read(r), dl = day(L), dr = day(R);
        if (dl !== dr) return dl > dr ? l : r;
        if (!dl) return l;
        const B = read(b);
        try {
            const merged = merge(key, day(B) === dl ? B : null, L, R);
            return merged === undefined ? l : JSON.stringify(merged);
        } catch (error) {
            if (error?.code !== 'merge-blocked') throw error;
            return l;
        }
    }

    /**
     * 一邊按過「分數歸零」、另一邊沒按（v3.76.2）：不能把兩邊的增減直接相加，否則歸零前的分數會活回來。
     * 以歸零那邊的分數為準，另一邊只有「歸零之後」的加扣分才加上去；歸零之前的明細照樣保留（寵物成長與金幣不受影響）。
     * 看不出來就擋下交給老師：兩邊都歸零、學期封存、另一邊的分數變化對不上明細、歸零後撤銷了歸零前的獎勵。
     * 算好的分數同時寫進兩邊，後面的三方合併就不會再加一次（2026-12-05 睿老師兩台電腦）。
     */
    function settleReset(base, local, remote) {
        const list = (src, k) => { const v = parse(k, src[k] ?? null); return Array.isArray(v) ? v.filter(isObject) : []; };
        const baseHistory = list(base, 'pointsHistory');
        const baseIds = new Set(baseHistory.map(x => String(x.id)));
        const fresh = src => list(src, 'pointsHistory').filter(x => !baseIds.has(String(x.id)));
        const localNew = fresh(local), remoteNew = fresh(remote);
        const resetsIn = records => records.filter(x => x.type === 'reset');
        const localResets = resetsIn(localNew), remoteResets = resetsIn(remoteNew);
        if (!localResets.length && !remoteResets.length) return [local, remote];

        const resetIsLocal = localResets.length > 0;
        const [cleared, other, added] = resetIsLocal ? [local, remote, remoteNew] : [remote, local, localNew];
        const resets = resetIsLocal ? localResets : remoteResets;
        const kinds = [['students', 'points'], ['groups', 'score']];
        const byId = items => new Map(items.map(x => [String(x.id), x]));
        const num = v => Number(v) || 0;
        const touched = kinds.some(([key, field]) => {
            const before = byId(list(base, key));
            return list(other, key).some(x => before.has(String(x.id)) && num(x[field]) !== num(before.get(String(x.id))[field]));
        });
        if (!touched) return [local, remote]; // 另一邊沒動分數，照一般規則就會採用歸零那邊

        const fail = () => { throw blocked('students.points'); };
        if ((localResets.length && remoteResets.length) || resets.some(x => x.archived)) fail();
        const resetAt = Math.max(...resets.map(recordTime));
        if (!Number.isFinite(resetAt)) fail();

        const timeById = new Map([...baseHistory, ...added].map(x => [String(x.id), recordTime(x)]));
        const otherGroups = list(other, 'groups');
        const groupOf = r => (r.petGroupId != null && otherGroups.find(g => String(g.id) === String(r.petGroupId)))
            || otherGroups.find(g => Array.isArray(g.members) && g.members.some(m => String(m?.id) === String(r.studentId)));
        const all = { students: new Map(), groups: new Map() }, after = { students: new Map(), groups: new Map() };
        const add = (map, id, points) => map.set(String(id), (map.get(String(id)) || 0) + points);
        for (const r of added) {
            const points = num(r.points);
            if (!points) continue;
            const time = recordTime(r);
            if (r.studentId == null || !Number.isFinite(time)) fail();
            const isAfter = time > resetAt;
            if (isAfter && r.petReverses != null && !(timeById.get(String(r.petReverses)) > resetAt)) fail();
            const group = groupOf(r);
            add(all.students, r.studentId, points);
            if (group) add(all.groups, group.id, points);
            if (!isAfter) continue;
            add(after.students, r.studentId, points);
            if (group) add(after.groups, group.id, points);
        }

        const out = [{ ...cleared }, { ...other }];
        for (const [key, field] of kinds) {
            const before = byId(list(base, key));
            const mine = parse(key, cleared[key] ?? null), theirs = parse(key, other[key] ?? null);
            if (!Array.isArray(mine) || !Array.isArray(theirs)) continue;
            const theirsById = byId(theirs.filter(isObject));
            for (const item of mine) {
                const id = String(item?.id), twin = theirsById.get(id);
                if (!twin || !before.has(id)) continue;
                // 另一邊的分數變化要能完全用它新增的明細解釋，否則分不出是歸零前還是歸零後調的
                if (num(twin[field]) - num(before.get(id)[field]) !== (all[key].get(id) || 0)) fail();
                item[field] = twin[field] = num(item[field]) + (after[key].get(id) || 0);
            }
            out[0][key] = JSON.stringify(mine);
            out[1][key] = JSON.stringify(theirs);
        }
        return resetIsLocal ? out : [out[1], out[0]];
    }

    /**
     * @param {Object<string, string|null>} base 上次共同版本（各鍵原始字串）
     * @param {Object<string, string|null>} local 本機
     * @param {Object<string, string|null>} remote 雲端
     * @param {string[]} keys 要合併的鍵
     * @param {string[]} [deviceKeys] 裝置偏好（主題、時鐘等）：一律保留本機
     * @returns {{ok:true, values:Object}|{ok:false, path:string}}
     */
    function mergeValues(base, local, remote, keys, deviceKeys = []) {
        const values = {};
        try {
            if (keys.includes('students') && keys.includes('pointsHistory')) [local, remote] = settleReset(base, local, remote);
            for (const key of keys) {
                const b = base[key] ?? null, l = local[key] ?? null, r = remote[key] ?? null;
                if (deviceKeys.includes(key) || l === r || b === r) values[key] = l;
                else if (b === l) values[key] = r;
                else if (DAILY_KEYS.includes(key)) values[key] = mergeDaily(key, b, l, r);
                else if (SCREEN_KEYS.includes(key)) {
                    // 白板文字等「這台螢幕上顯示的東西」兩邊都改過：能合併就合併，合不了保留這台的，
                    // 不能因為一段白板文字讓整班的加扣分都傳不上去（柏老師 11/12～11/20 卡了 9 天）。
                    try {
                        const merged = merge(key, parse(key, b), parse(key, l), parse(key, r));
                        values[key] = merged === undefined ? null : JSON.stringify(merged);
                    } catch (error) {
                        if (error?.code !== 'merge-blocked') throw error;
                        values[key] = l;
                    }
                }
                else {
                    const merged = merge(key, parse(key, b), parse(key, l), parse(key, r));
                    values[key] = merged === undefined ? null : JSON.stringify(merged);
                }
            }
        } catch (error) {
            if (error?.code === 'merge-blocked') return { ok: false, path: error.path };
            throw error;
        }
        return { ok: true, values };
    }

    /** 紀錄建立時間：新紀錄有 createdAtMs，舊紀錄的編號就是 Date.now()。看不出時間回傳 NaN。 */
    const recordTime = r => { const t = Number(r?.createdAtMs) || Number(r?.id); return Number.isFinite(t) && t > 0 ? t : NaN; };
    const APPEND_ONLY = ['pointsHistory', 'lotteryHistory'];
    const SUBSET = ['students', 'notebookEntries', 'homeworkList'];

    /**
     * 共同舊版本已被清理，兩邊又各有對方沒有的紀錄時（久沒開的電腦還留著當時沒傳上去的加扣分）：
     * 以雲端為主，把這台多出來、只會新增不會修改的加扣分與抽籤紀錄補進去，學生與小組分數跟著加上。
     * 任何一項看不出來就放棄，交給老師（2026-11-20 東老師的另一台電腦留著 11/12 的 3 筆加扣分）。
     *  - 這台不能有雲端沒有的學生、聯絡簿、作業（沒有基準分不出是這台新增還是雲端刪除）
     *  - 補進去的紀錄要比兩邊共有的最新一筆還晚：學期封存清掉的舊紀錄不會被救回來
     *  - 這台不能有重新計分；雲端在這些紀錄之後重新計分過也不合併（分數該不該算進去要老師決定）
     *  - 兩邊撤銷同一筆獎勵不合併（會沖回兩次）
     * 其餘設定（寵物商店、座位表、白板等）採用雲端，這台原本的資料由呼叫端另存副本。
     * @returns {{ok:true, changes:Object<string,string>, added:number}|{ok:false, path:string}}
     */
    function unionWithoutBase(local, remote) {
        const read = (src, k) => { const v = parse(k, src[k] ?? null); return v == null ? [] : v; };
        try {
            for (const k of SUBSET) {
                const l = read(local, k), r = read(remote, k);
                if (!Array.isArray(l) || !Array.isArray(r)) throw blocked('no-base');
                const ids = new Set(r.map(x => String(x?.id)));
                if (l.some(x => x?.id == null || !ids.has(String(x.id)))) throw blocked('no-base');
            }
            const lists = {};
            let added = 0;
            for (const k of APPEND_ONLY) {
                const l = read(local, k), r = read(remote, k);
                if (!Array.isArray(l) || !Array.isArray(r) || ![...l, ...r].every(isObject)) throw blocked('no-base');
                const remoteIds = new Set(r.map(x => String(x.id)));
                const mine = l.filter(x => !remoteIds.has(String(x.id)));
                const shared = l.filter(x => remoteIds.has(String(x.id))).map(recordTime).filter(Number.isFinite);
                const latestShared = shared.length ? Math.max(...shared) : -Infinity;
                if (mine.some(x => !(recordTime(x) > latestShared))) throw blocked('no-base');
                // 兩邊都有加扣分紀錄、卻沒有任何一筆相同：不是「各自多了幾筆」，而是其中一邊整批換過
                // （另一台做過學期封存後又加了分）。這時把這台的舊紀錄補上去，封存清掉的分數與金幣會重複計算。
                if (k === 'pointsHistory' && mine.length && r.length && !l.some(x => remoteIds.has(String(x.id)))) throw blocked('no-base');
                lists[k] = { remote: r, mine };
                added += mine.length;
            }
            if (!added) throw blocked('no-base');

            const ph = lists.pointsHistory;
            const firstMine = Math.min(...ph.mine.map(recordTime));
            if (ph.mine.some(x => x.type === 'reset')) throw blocked('no-base');
            if (ph.remote.some(x => x.type === 'reset' && recordTime(x) > firstMine)) throw blocked('no-base');
            const reversed = new Set(ph.remote.filter(x => x.petReverses != null).map(x => String(x.petReverses)));
            if (ph.mine.some(x => x.petReverses != null && reversed.has(String(x.petReverses)))) throw blocked('no-base');

            // 寵物期初值只有學期封存會改：兩邊不同代表其中一邊封存過，補紀錄會重複計算
            if (carryDiffers(read(local, 'students'), read(remote, 'students'))) throw blocked('no-base');

            const students = read(remote, 'students').map(s => ({ ...s }));
            const groupsRaw = parse('groups', remote.groups ?? null);
            if (groupsRaw != null && !Array.isArray(groupsRaw)) throw blocked('no-base');
            const groups = (groupsRaw || []).map(g => ({ ...g }));
            const byId = new Map(students.map(s => [String(s.id), s]));
            for (const r of ph.mine) {
                const points = Number(r.points) || 0;
                if (r.studentId == null) { if (points) throw blocked('no-base'); continue; }
                const s = byId.get(String(r.studentId));
                if (!s) throw blocked('no-base');
                if (!points) continue;
                s.points = (Number(s.points) || 0) + points;
                const g = (r.petGroupId != null && groups.find(x => String(x.id) === String(r.petGroupId)))
                    || groups.find(x => Array.isArray(x.members) && x.members.some(m => String(m?.id) === String(r.studentId)));
                if (g) g.score = (Number(g.score) || 0) + points;
            }
            // 這台補上的加分讓蛋孵化了：沿用這台抽到的寵物，等級取兩邊較高的
            for (const ls of read(local, 'students')) {
                const s = byId.get(String(ls?.id));
                if (!s) continue;
                if (ls.classPetRevealed === true && s.classPetRevealed !== true) for (const k of HATCH) { if (Object.hasOwn(ls, k)) s[k] = ls[k]; }
                if (typeof ls.petMaxLevel === 'number' && typeof s.petMaxLevel === 'number') s.petMaxLevel = Math.max(ls.petMaxLevel, s.petMaxLevel);
            }

            const newestFirst = list => list.map((x, i) => [x, i]).sort((a, b) => ((recordTime(b[0]) || 0) - (recordTime(a[0]) || 0)) || a[1] - b[1]).map(p => p[0]);
            const changes = { students: JSON.stringify(students) };
            if (groupsRaw != null) changes.groups = JSON.stringify(groups);
            for (const k of APPEND_ONLY) if (lists[k].mine.length) changes[k] = JSON.stringify(newestFirst([...lists[k].mine, ...lists[k].remote]));
            return { ok: true, changes, added };
        } catch (error) {
            if (error?.code === 'merge-blocked') return { ok: false, path: 'no-base' };
            throw error;
        }
    }

    /** 同一位學生的寵物期初值（成長、金幣）兩邊不同。只有學期封存會改這兩個數字。 */
    function carryDiffers(localStudents, remoteStudents) {
        const carry = s => `${Number(s?.petCarryXp) || 0}/${Number(s?.petCarryCoins) || 0}`;
        const remote = new Map((Array.isArray(remoteStudents) ? remoteStudents : []).map(s => [String(s?.id), carry(s)]));
        return (Array.isArray(localStudents) ? localStudents : []).some(s => remote.has(String(s?.id)) && remote.get(String(s?.id)) !== carry(s));
    }

    /**
     * 沒有共同舊版本時，「這台的紀錄完整包含雲端」不一定代表雲端只是比較舊：
     * 另一台做過學期封存、清空紀錄，雲端的紀錄一樣會變少。這時整份採用這台，等於把封存悄悄復原
     * （舊明細回到雲端、分數與寵物期初值被蓋回去，2026-11-23 全站檢測）。
     * 下面任何一項成立，就看不出雲端是「比較舊」還是「被清過」，回傳 true 交給老師比較：
     *  - 這台有加扣分紀錄，雲端一筆都沒有
     *  - 這台多出來的加扣分，不是每一筆都比兩邊共有的最新一筆還晚（雲端少掉的是舊紀錄）
     *  - 學生的寵物期初值兩邊不同
     * （雲端有「重新計分／學期封存」標記而這台沒有的情況，呼叫端的「完整包含」判斷已經擋掉。）
     */
    function remoteLooksCleared(local, remote) {
        const read = (src, k) => { const v = parse(k, src[k] ?? null); return v == null ? [] : v; };
        try {
            const l = read(local, 'pointsHistory'), r = read(remote, 'pointsHistory');
            if (!Array.isArray(l) || !Array.isArray(r)) return true;
            const remoteIds = new Set(r.map(x => String(x?.id)));
            const mine = l.filter(x => !remoteIds.has(String(x?.id)));
            if (mine.length) {
                if (!r.length) return true;
                const shared = l.filter(x => remoteIds.has(String(x?.id))).map(recordTime).filter(Number.isFinite);
                const latestShared = shared.length ? Math.max(...shared) : -Infinity;
                if (mine.some(x => !(recordTime(x) > latestShared))) return true;
            }
            return carryDiffers(read(local, 'students'), read(remote, 'students'));
        } catch (error) {
            return true;
        }
    }

    const api = { mergeValues, unionWithoutBase, remoteLooksCleared };
    if (typeof window !== 'undefined') window.CloudMerge = api;
    if (typeof module !== 'undefined') module.exports = api;
})();
