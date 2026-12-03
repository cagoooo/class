/**
 * 班級寵物分享（老師端）
 *
 * 把目前班級的寵物狀態整理成「去識別化快照」發布到 Firestore petShares/{分享碼}，
 * 學生拿到連結後在 pets.html 免登入檢視與互動。快照不含分數、加扣分原因與學生內部編號。
 * 分享清單直接查詢雲端（ownerUid == 老師本人），不寫入 petSettings，不影響班級同步。
 */
(function () {
    'use strict';
    const COLLECTION = 'petShares', SCHEMA = 1, MAX_PAYLOAD = 180000;
    const INDEX_KEY = 'petShareIndex', PUBLISHED_KEY = 'petSharePublished', PREVIEW_KEY = 'petSharePreview';
    const NAME_MODES = { masked: '座號＋遮罩姓名（例：王○明）', full: '座號＋完整姓名', seat: '只顯示座號' };
    const NAME_MODE_SHORT = { masked: '遮罩姓名', full: '完整姓名', seat: '只顯示座號' };
    const QR_SCRIPT = (document.currentScript?.src ? new URL('vendor/', document.currentScript.src).href : 'js/vendor/') + 'qrcode-generator.js?v=1.4.4';
    const PET_ASSETS = document.currentScript?.src ? new URL('../assets/pets/rendered/', document.currentScript.src).href : 'assets/pets/rendered/';

    const el = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
    const button = (text, action, cls) => { const b = el('button', text, cls); b.type = 'button'; b.addEventListener('click', action); return b; };
    const cid = () => localStorage.getItem('currentClassId') || 'default';
    const className = () => window.ClassProfiles?.currentProfile?.()?.name || '預設班級';
    const uid = () => window.FirebaseConfig?.getCurrentUserId?.() || null;
    const db = () => window.FirebaseConfig?.getDb?.() || null;
    const isTeacher = () => !!(window.FirebaseConfig?.isGoogleUser?.() && uid() && db());
    const readJson = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; } };
    const writeJson = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } };

    function hash(text) {
        // 兩組種子的 FNV-1a；只用來比對快照有無變動與產生匿名鍵，不作安全用途。
        let a = 0x811c9dc5, b = 0x01000193;
        for (let i = 0; i < text.length; i++) {
            const code = text.charCodeAt(i);
            a = Math.imul(a ^ code, 0x01000193); b = Math.imul(b ^ code, 0x85ebca6b);
        }
        return (a >>> 0).toString(36) + (b >>> 0).toString(36);
    }
    function maskName(name) {
        const chars = Array.from(String(name || '').trim());
        if (chars.length <= 1) return chars.join('');
        if (chars.length === 2) return chars[0] + '○';
        return chars[0] + '○'.repeat(Math.min(chars.length - 2, 2)) + chars[chars.length - 1];
    }
    function day(value) {
        return value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString().slice(0, 10) : null;
    }
    /** 純函式：只挑出學生頁需要的欄位。新增欄位前請確認它適合公開給拿到連結的人。 */
    function buildPayload(source, options = {}) {
        const P = window.ClassPets, { students = [], pointsHistory = [], config = {}, classId = 'default' } = source;
        const nameMode = Object.hasOwn(NAME_MODES, options.nameMode) ? options.nameMode : 'masked';
        const showCoins = !!options.showCoins;
        const payload = {
            v: SCHEMA, className: String(source.className || '').slice(0, 40), nameMode,
            students: students.map(s => {
                const xp = P.xpFor(s.id, pointsHistory, Number(s.petCarryXp) || 0), hatched = xp >= 10;
                const entry = {
                    key: hash(classId + ':' + s.id),
                    seat: String(s.number || s.seatNumber || '').slice(0, 12),
                    name: nameMode === 'full' ? String(s.name || '').slice(0, 30) : nameMode === 'masked' ? maskName(s.name) : '',
                    xp,
                    // 尚未孵化的蛋不透露種類，保留盲盒驚喜。
                    kind: hatched ? (Object.hasOwn(P.pets, s.classPet) ? s.classPet : 'cat') : null,
                    mood: hatched && Object.hasOwn(P.moods, s.classPetMood) ? s.classPetMood : 'normal',
                    nick: String(s.petNickname || '').slice(0, 20),
                    maxLevel: Math.max(P.stage(xp).level, Number(s.petMaxLevel) || 0),
                    hatchedAt: hatched ? day(s.petHatchedAt) : null,
                };
                if (showCoins) entry.coins = P.coinsFor(s.id, pointsHistory, Number(s.petCarryCoins) || 0);
                return entry;
            }),
            collection: Object.fromEntries(Object.entries(P.collectionFor(students, pointsHistory, config))
                .map(([kind, found]) => [kind, { maxLevel: found.maxLevel, discoveredAt: day(found.discoveredAt) }])),
            quests: (config.quests || []).filter(q => !q.claimedAt && !q.archivedAt).map(q => ({
                name: String(q.name || '').slice(0, 40), target: q.target, progress: Math.min(q.target, Math.max(0, P.questProgress(q))),
                startDate: q.startDate || '', endDate: q.endDate || '' })),
            questsDone: (config.quests || []).filter(q => q.claimedAt).length,
            eggs: (config.collectionEggs || []).map(egg => ({ kind: Object.hasOwn(P.pets, egg.kind) ? egg.kind : null, from: String(egg.questName || '').slice(0, 40) })),
        };
        if (showCoins) payload.products = (config.products || []).filter(p => p.active).map(p => ({ name: String(p.name || '').slice(0, 40), cost: p.cost }));
        return payload;
    }

    // 分享清單快取：{ uid, shares: { [classId]: { id, className, nameMode, showCoins, updatedAt } } }
    let index = readJson(INDEX_KEY, { uid: null, shares: {} });
    // verified：本次開啟已向雲端確認過分享清單。未確認前只顯示快取、不寫入，避免把已停止的連結又建立回來。
    let loadState = 'idle', loadedFor = null, verified = false, panel = null, notice = '', working = false, publishing = false, queued = false, timer;
    let draft = { nameMode: 'masked', showCoins: false };
    const sessionBaseline = new Map();
    const shares = () => index.uid === uid() ? index.shares : {};
    const current = () => shares()[cid()] || null;
    const saveIndex = () => writeJson(INDEX_KEY, index);
    const shareUrl = id => new URL('pets.html?s=' + encodeURIComponent(id), location.href).href;
    // 班級切換會整頁重新載入；仍再確認記憶體資料確實屬於目前班級，避免把別班名單發布出去。
    const dataReady = () => Array.isArray(window.students) && !!window.ClassPets &&
        (window.STUDENTS_KEY || 'students') === (cid() === 'default' ? 'students' : 'students-' + cid());
    const source = () => ({ students: window.students, pointsHistory: window.pointsHistory || [], config: window.ClassPets.settings(), className: className(), classId: cid() });
    function randomId() {
        const bytes = crypto.getRandomValues(new Uint8Array(18));
        return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_');
    }
    // Firebase 在頁面載入約半秒後才初始化、再還原上次的 Google 登入。在它回報結果之前
    // 不能當成「未登入」，否則已登入的老師停在寵物頁重新整理時，會被要求再登入一次。
    let authKnown = false, authWaitTimer = null, authWaitExpired = false;
    const rememberedGoogle = () => readJson('firebaseUserProfile', null)?.isAnonymous === false;
    const restoringLogin = () => !isTeacher() && !authKnown && !authWaitExpired && rememberedGoogle();
    function watchAuth(attempt = 0) {
        const config = window.FirebaseConfig;
        if (!config?.onAuthStateChanged) return;
        // Firebase 尚未初始化時 FirebaseConfig.onAuthStateChanged 掛不上監聽，所以等它就緒再掛。
        if (!config.getDb?.()) { if (attempt < 150) setTimeout(() => watchAuth(attempt + 1), 400); return; }
        config.onAuthStateChanged(() => {
            authKnown = true; clearTimeout(authWaitTimer);
            if (!panel) return;
            paint();
            if (isTeacher() && loadedFor !== uid()) refresh();
        });
    }
    let publishFailed = false, statusNode = null;
    function say(message) { notice = message || ''; paint(); }
    /** 只更新提示文字、不重畫面板：重畫會換掉按鈕，可能吃掉老師正要按下的那一下。 */
    function setStatus(message) {
        notice = message || '';
        if (!statusNode?.isConnected) return paint();
        statusNode.textContent = notice; statusNode.hidden = !notice;
    }
    function flash(control, text) {
        if (!control.dataset.label) control.dataset.label = control.textContent;
        control.textContent = text;
        setTimeout(() => { if (control.textContent === text) control.textContent = control.dataset.label; }, 2000);
    }
    /**
     * 學校 Wi-Fi 連著但出不了外網時，雲端寫入會一直等不到回應：以前按鈕就永遠卡在「處理中」（v3.74.3）。
     * 20 秒沒完成就當成失敗，讓老師可以再按一次。
     */
    function withTimeout(promise, ms = 20000) {
        let timer;
        const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('連線逾時'), { code: 'timeout' })), ms); });
        return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
    }
    function describe(error) {
        if (error?.code === 'timeout') return '連線太久沒有回應（可能是學校網路連不到外面）。請確認網路後再試一次。';
        if (error?.code === 'permission-denied') return '雲端拒絕這次操作：這個連結可能屬於另一個帳號，或雲端規則尚未更新。請重新產生連結，或稍後再試。';
        if (error?.code === 'unavailable' || navigator.onLine === false) return '目前離線，恢復連線後再試一次。';
        return '這次操作沒有完成，請稍後再試。';
    }
    function logUsage(action) {
        try { window.UsageNotify?.pet?.('settings', { classId: cid(), className: className(), action }); } catch { /* 通知不能阻擋主流程 */ }
    }

    async function refresh() {
        if (!isTeacher() || loadState === 'loading') return;
        const owner = uid(); loadState = 'loading'; verified = false; paint();
        try {
            const snap = await db().collection(COLLECTION).where('ownerUid', '==', owner).get({ source: 'server' });
            const found = {};
            snap.forEach(doc => {
                const data = doc.data(), at = data.updatedAt?.toMillis?.() || 0;
                const entry = { id: doc.id, className: data.className || '', nameMode: data.nameMode, showCoins: !!data.showCoins, updatedAt: at };
                const newest = found[data.classId];
                // 兩台裝置同時替同一班建立連結時，較舊的那個仍列在清單裡，讓老師看得到也停得掉。
                if (newest && newest.updatedAt >= at) found['dup:' + doc.id] = { ...entry, className: entry.className + '（較舊的連結）' };
                else {
                    if (newest) found['dup:' + newest.id] = { ...newest, className: newest.className + '（較舊的連結）' };
                    found[data.classId] = entry;
                }
            });
            if (owner !== uid()) { loadState = 'idle'; return; }
            index = { uid: owner, shares: found }; saveIndex();
            loadState = 'ready'; loadedFor = owner; verified = true;
        } catch (error) {
            console.warn('[PetShare] 讀取分享清單失敗', error);
            // 離線時沿用上次快取，讓老師仍能複製既有連結。
            loadState = index.uid === owner ? 'ready' : 'error'; loadedFor = owner;
        }
        paint(); changed();
    }

    async function publish({ force = false } = {}) {
        const share = current();
        if (!share || !verified || !isTeacher() || !dataReady()) return false;
        const payload = JSON.stringify(buildPayload(source(), share));
        if (payload.length > MAX_PAYLOAD) { say('這個班級的寵物資料超過分享上限，暫時無法更新學生頁。'); return false; }
        const digest = hash(payload), published = readJson(PUBLISHED_KEY, {});
        // 這台裝置沒發布過這個連結時，以開啟當下的資料為基準：只有之後真的變動才送出，
        // 避免一台尚未同步的舊裝置一打開就蓋掉學生頁上較新的狀態。
        if (!published[share.id] && !sessionBaseline.has(share.id)) sessionBaseline.set(share.id, digest);
        if (!force && digest === (published[share.id] || sessionBaseline.get(share.id))) return true;
        if (publishing) { queued = true; return false; }
        publishing = true;
        try {
            await withTimeout(db().collection(COLLECTION).doc(share.id).set({
                ownerUid: uid(), classId: cid(), className: className().slice(0, 80), nameMode: share.nameMode, showCoins: !!share.showCoins,
                schema: SCHEMA, payload, updatedAt: firebase.firestore.FieldValue.serverTimestamp() }));
            published[share.id] = digest; writeJson(PUBLISHED_KEY, published);
            share.updatedAt = Date.now(); share.className = className(); saveIndex();
            if (notice.startsWith('學生頁更新失敗')) notice = '';
            publishFailed = false;
            paint();
            return true;
        } catch (error) {
            console.warn('[PetShare] 更新學生頁失敗', error);
            publishFailed = true;
            say('學生頁更新失敗：' + describe(error));
            return false;
        } finally {
            publishing = false;
            if (queued) { queued = false; changed(); }
        }
    }
    /** ClassPets 每次重畫後呼叫；稍等一下再比對，連續加分只會送出最後一次。 */
    function changed() {
        clearTimeout(timer);
        if (!current() || !verified || !isTeacher()) return;
        timer = setTimeout(() => { if (navigator.onLine !== false) publish(); }, 2500);
    }

    async function run(task) {
        if (working) return;
        working = true; paint();
        try { await task(); } catch (error) { console.warn('[PetShare]', error); notice = describe(error); }
        finally { working = false; paint(); }
    }
    function create(options) {
        return run(async () => {
            if (!dataReady()) { notice = '班級資料尚未準備好，請重新整理後再試。'; return; }
            const owner = uid(), classId = cid(), share = { id: randomId(), className: className(), nameMode: options.nameMode, showCoins: !!options.showCoins, updatedAt: 0 };
            if (index.uid !== owner) index = { uid: owner, shares: {} };
            index.shares[classId] = share;
            if (await publish({ force: true })) { notice = '✓ 分享連結已建立，複製後傳給本班學生與家長。'; logUsage('建立寵物分享連結'); }
            else delete index.shares[classId];
            saveIndex();
        });
    }
    async function remove(classId) {
        const share = shares()[classId]; if (!share) return;
        await withTimeout(db().collection(COLLECTION).doc(share.id).delete());
        delete index.shares[classId]; saveIndex();
        const published = readJson(PUBLISHED_KEY, {}); delete published[share.id]; writeJson(PUBLISHED_KEY, published);
        sessionBaseline.delete(share.id);
    }
    function stop(classId) {
        return run(async () => {
            const name = shares()[classId]?.className || '這個班級';
            if (!await confirmShare(`停止分享「${name}」的寵物頁？\n連結會立即失效，學生將無法再開啟；班級資料與寵物不受影響。`)) return;
            await remove(classId); notice = '已停止分享，原連結已失效。'; logUsage('停止寵物分享');
        });
    }
    function regenerate() {
        return run(async () => {
            const old = current(); if (!old) return;
            if (!await confirmShare('重新產生連結？\n舊連結會立即失效，需要把新連結再傳給學生一次。')) return;
            const options = { nameMode: old.nameMode, showCoins: old.showCoins };
            await remove(cid());
            index.shares[cid()] = { id: randomId(), className: className(), ...options, updatedAt: 0 };
            if (await publish({ force: true })) { notice = '✓ 已產生新連結，舊連結已失效。'; logUsage('重新產生寵物分享連結'); }
            else delete index.shares[cid()];
            saveIndex();
        });
    }
    function updateOptions(changes) {
        const share = current();
        if (!share) { draft = { ...draft, ...changes }; paint(); return; }
        return run(async () => {
            const before = { nameMode: share.nameMode, showCoins: share.showCoins };
            Object.assign(share, changes);
            if (await publish({ force: true })) { saveIndex(); notice = '✓ 顯示設定已更新，學生重新整理後生效。'; }
            else Object.assign(share, before);
        });
    }
    function preview() {
        if (!dataReady()) return say('班級資料尚未準備好，請重新整理後再試。');
        const options = current() || draft;
        if (!writeJson(PREVIEW_KEY, { at: Date.now(), payload: buildPayload(source(), options) })) return say('瀏覽器儲存空間不足，無法開啟預覽。');
        window.open(new URL('pets.html?preview=1', location.href).href, '_blank', 'noopener');
    }
    async function copy(text, control, done) {
        try { await navigator.clipboard.writeText(text); }
        catch {
            const field = el('textarea'); field.value = text; field.style.cssText = 'position:fixed;opacity:0';
            document.body.append(field); field.select();
            try { document.execCommand('copy'); } finally { field.remove(); }
        }
        flash(control, '✓ 已複製'); setStatus(done);
    }
    // QR Code 函式庫（qrcode-generator，MIT）只在老師第一次按下按鈕時才載入。
    let qrLoading = null;
    function loadQr() {
        if (window.qrcode) return Promise.resolve(window.qrcode);
        qrLoading = qrLoading || new Promise((resolve, reject) => {
            const script = el('script'); script.src = QR_SCRIPT;
            script.onload = () => window.qrcode ? resolve(window.qrcode) : reject(new Error('qrcode unavailable'));
            script.onerror = () => { qrLoading = null; script.remove(); reject(new Error('qrcode load failed')); };
            document.head.append(script);
        });
        return qrLoading;
    }
    const loadImage = src => new Promise(resolve => {
        const image = new Image(); image.onload = () => resolve(image); image.onerror = () => resolve(null); image.src = src;
    });
    /**
     * 畫成一張可投影、下載或列印的卡片：上方色帶放班級名稱與神祕蛋，下方是 QR Code 與掃描步驟。
     * QR 一律白底黑碼並保留完整靜區，深色模式也不反轉，確保掃得到；蛋圖載入失敗時照常出圖。
     */
    async function drawQrCard(make, url, name) {
        const qr = make(0, 'M'); qr.addData(url); qr.make();
        const count = qr.getModuleCount(), quiet = 4, cell = Math.floor(660 / (count + quiet * 2)), size = cell * (count + quiet * 2);
        const width = 900, band = 250, top = band + 46, left = (width - size) / 2, height = top + size + 176;
        const canvas = el('canvas'); canvas.width = width; canvas.height = height;
        const ctx = canvas.getContext('2d'), fonts = 'system-ui, "Microsoft JhengHei", "Noto Sans TC", sans-serif';
        // 只用神祕蛋當裝飾：不透露任何尚未被班級發現的寵物種類。
        const [bigEgg, smallEgg] = await Promise.all(['hatching', 'crack'].map(stage => loadImage(`${PET_ASSETS}mystery-egg-${stage}.webp?v=3.36.0`)));
        const line = (text, x, y, px, weight, color, limit) => {
            // 班級名稱長短不一，超出寬度就縮小字級。
            do { ctx.font = `${weight} ${px}px ${fonts}`; px -= 2; } while (ctx.measureText(text).width > limit && px > 18);
            ctx.fillStyle = color; ctx.fillText(text, x, y);
        };
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, height);
        ctx.fillStyle = '#1f7a66'; ctx.fillRect(0, 0, width, band);
        ctx.fillStyle = 'rgba(255,255,255,.08)';
        for (let y = 20, row = 0; y < band; y += 28, row++) for (let x = row % 2 ? 34 : 20; x < width; x += 28) { ctx.beginPath(); ctx.arc(x, y, 2.5, 0, Math.PI * 2); ctx.fill(); }
        const textLimit = bigEgg ? 540 : 780;
        ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        line(`${name}的寵物樂園`, 64, 102, 66, 800, '#fff', textLimit);
        line('掃描 QR Code，回家也能看全班的寵物', 64, 178, 30, 500, 'rgba(255,255,255,.92)', textLimit);
        if (smallEgg) ctx.drawImage(smallEgg, 618, 84, 144, 162);
        if (bigEgg) ctx.drawImage(bigEgg, 712, 36, 184, 207);
        ctx.strokeStyle = '#c9dfd5'; ctx.lineWidth = 3; ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(left - 14, top - 14, size + 28, size + 28, 28); else ctx.rect(left - 14, top - 14, size + 28, size + 28);
        ctx.stroke();
        ctx.fillStyle = '#000';
        for (let row = 0; row < count; row++) for (let col = 0; col < count; col++) {
            if (qr.isDark(row, col)) ctx.fillRect(left + (col + quiet) * cell, top + (row + quiet) * cell, cell, cell);
        }
        ctx.textAlign = 'center';
        line('① 打開相機　② 對準 QR Code　③ 點一下連結', width / 2, top + size + 74, 30, 700, '#17332c', 820);
        line('班級小管家 · 班級寵物', width / 2, height - 44, 24, 500, '#5b7068', 820);
        canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', `${name}寵物分享連結的 QR Code`);
        return canvas;
    }
    async function showQr(url, name) {
        let make;
        try { make = await loadQr(); } catch (error) { console.warn('[PetShare]', error); return say('QR Code 元件載入失敗，請確認網路連線後再試一次。'); }
        const canvas = await drawQrCard(make, url, name);
        const dialog = el('dialog', undefined, 'pet-qr'), title = el('h3', `${name} 的分享 QR Code`);
        title.id = 'pet-qr-title'; dialog.setAttribute('aria-labelledby', title.id);
        const close = () => { dialog.close(); dialog.remove(); };
        const download = () => canvas.toBlob(blob => {
            const link = el('a'); link.href = URL.createObjectURL(blob);
            link.download = `${name.replace(/[\\/:*?"<>|]/g, '')}-寵物分享QRCode.png`;
            link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        }, 'image/png');
        const print = () => {
            // 用隱藏框架只列印這張卡片，不受主畫面版面影響。
            const frame = el('iframe'); frame.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden'; frame.setAttribute('aria-hidden', 'true');
            document.body.append(frame);
            const image = frame.contentDocument.createElement('img');
            image.style.cssText = 'display:block;width:100%;max-width:150mm;margin:0 auto';
            image.onload = () => { frame.contentWindow.onafterprint = () => frame.remove(); frame.contentWindow.focus(); frame.contentWindow.print(); };
            frame.contentDocument.body.style.margin = '0'; frame.contentDocument.body.append(image);
            image.src = canvas.toDataURL('image/png');
        };
        const zoom = button('放大投影', () => {
            const projected = dialog.classList.toggle('is-projected');
            zoom.textContent = projected ? '縮小' : '放大投影'; zoom.setAttribute('aria-pressed', String(projected));
        });
        zoom.setAttribute('aria-pressed', 'false');
        const header = el('header'), actions = el('div', undefined, 'pet-tools');
        header.append(title, button('關閉', close));
        actions.append(button('下載圖片', download, 'pet-primary'));
        if (window.ClipboardItem && navigator.clipboard?.write) {
            // 複製後可直接貼到 LINE、文件或簡報，不必先存檔。
            const copyImage = button('複製圖片', () => canvas.toBlob(async blob => {
                try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); flash(copyImage, '✓ 已複製'); }
                catch { flash(copyImage, '無法複製，請改用下載'); }
            }, 'image/png'));
            actions.append(copyImage);
        }
        actions.append(button('列印', print), zoom);
        dialog.append(header, canvas, actions, el('p', '投影在教室讓學生掃描，或貼到聯絡簿、班級群組。重新產生連結後，舊的 QR Code 會跟著失效。', 'pet-qr-hint'));
        dialog.addEventListener('cancel', e => { e.preventDefault(); close(); });
        // 點對話框外的暗色區域也能關閉（點在對話框內的留白不算）。
        dialog.addEventListener('click', e => {
            const box = dialog.getBoundingClientRect();
            if (e.target === dialog && (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom)) close();
        });
        document.body.append(dialog); dialog.showModal(); actions.querySelector('button').focus();
    }
    function confirmShare(message) {
        return new Promise(resolve => {
            const dialog = el('dialog', undefined, 'pet-confirm'), title = el('h3', '確認分享設定');
            title.id = 'pet-share-confirm-title'; dialog.setAttribute('aria-labelledby', title.id);
            const finish = value => { dialog.close(); dialog.remove(); resolve(value); };
            const actions = el('div', undefined, 'pet-tools');
            actions.append(button('取消', () => finish(false)), button('確定', () => finish(true), 'pet-primary'));
            dialog.append(title, el('p', message), actions);
            dialog.addEventListener('cancel', e => { e.preventDefault(); finish(false); });
            document.body.append(dialog); dialog.showModal(); actions.querySelector('button').focus();
        });
    }

    function timeLabel(at) {
        const date = new Date(at), today = date.toDateString() === new Date().toDateString();
        return (today ? '今天 ' : `${date.getMonth() + 1}/${date.getDate()} `) + date.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
    }
    /** 顯示設定：姓名用三選一按鈕，並即時示範學生實際會看到的樣子。 */
    function settingsCard(options) {
        const card = el('section', undefined, 'pet-share-card'), locked = working || !verified;
        const group = el('div', undefined, 'pet-share-segment'); group.setAttribute('role', 'group'); group.setAttribute('aria-label', '學生頁的姓名顯示');
        for (const [value, label] of Object.entries(NAME_MODE_SHORT)) {
            const choice = button(label, () => { if (options.nameMode !== value) updateOptions({ nameMode: value }); });
            choice.setAttribute('aria-pressed', String(options.nameMode === value)); choice.disabled = locked; choice.dataset.petFocus = 'share-name-' + value;
            group.append(choice);
        }
        const sample = window.students?.[0], seat = String(sample?.number || sample?.seatNumber || '1'), name = sample?.name || '王小明';
        const shown = options.nameMode === 'seat' ? `${seat} 號` : `${seat} ${options.nameMode === 'full' ? name : maskName(name)}`;
        const toggle = el('label', undefined, 'pet-share-switch'), check = el('input'), text = el('span');
        check.type = 'checkbox'; check.checked = !!options.showCoins; check.disabled = locked; check.dataset.petFocus = 'share-coins';
        check.setAttribute('role', 'switch');
        check.addEventListener('change', () => updateOptions({ showCoins: check.checked }));
        text.append(el('strong', '顯示金幣與商店獎勵'), el('small', '學生可看到每位同學的金幣餘額，以及可以兌換的獎勵'));
        toggle.append(check, text);
        card.append(el('h3', '學生頁顯示設定'), el('p', '姓名顯示方式', 'pet-share-label'), group, el('p', `學生會看到：${shown}`, 'pet-share-sample'), toggle);
        return card;
    }
    function linkCard(share) {
        const card = el('section', undefined, 'pet-share-card pet-share-linkcard'), url = shareUrl(share.id);
        const head = el('div', undefined, 'pet-share-cardhead'), sync = el('span', undefined, 'pet-share-sync' + (publishFailed ? ' is-failed' : verified ? '' : ' is-offline'));
        sync.append(el('span', publishFailed ? '上次更新沒有送出' : !share.updatedAt ? '建立中…' : `${verified ? '已同步' : '離線'} · ${timeLabel(share.updatedAt)}`));
        if (share.updatedAt) {
            // 自動更新已涵蓋日常操作；手動更新只作備援（更新失敗後重送，或要以這台裝置的資料為準）。
            const manual = button('手動更新', () => run(async () => { if (await publish({ force: true })) notice = '✓ 學生頁已更新。'; }), 'pet-share-refresh');
            manual.disabled = working || !verified; manual.title = '通常不需要。學生頁沒有跟上時，可手動送出這台裝置目前的資料';
            sync.append(manual);
        }
        head.append(el('h3', `${className()} 的學生頁連結`), sync);
        const row = el('div', undefined, 'pet-share-link'), field = el('input');
        field.readOnly = true; field.value = url; field.setAttribute('aria-label', '本班寵物分享連結');
        field.addEventListener('focus', () => field.select());
        const copyLink = button('複製連結', () => copy(url, copyLink, '✓ 連結已複製，可貼到班級群組或聯絡簿。'), 'pet-primary');
        row.append(field, copyLink);
        const actions = el('div', undefined, 'pet-share-actions');
        actions.append(button('顯示 QR Code', () => showQr(url, className())));
        if (navigator.share) actions.append(button('分享到 App', () => navigator.share({ title: className() + '的寵物樂園', text: '來看看我們班的寵物！', url }).catch(() => {})));
        actions.append(button('開啟學生頁', () => window.open(url, '_blank', 'noopener')));
        card.append(head, row, actions, el('p', '加分、孵化、升級或修改名單後，學生頁會自動更新。', 'pet-share-note'));
        return card;
    }
    function startCard() {
        const card = el('section', undefined, 'pet-share-card pet-share-linkcard'), points = el('ul', undefined, 'pet-share-points');
        // v3.76.1：三步驟圖卡，取代一段一段的說明。
        points.className = 'pet-flow pet-share-points';
        for (const [icon, title, note] of [['🔗', '建立連結', '按下方按鈕'], ['📱', '傳給學生', '貼到群組或給 QR Code'], ['🏠', '在家就能看', '加分後自動更新']]) {
            const li = el('li'); li.append(el('span', icon, 'pet-flow-icon'), el('strong', title), el('small', note)); points.append(li);
        }
        const actions = el('div', undefined, 'pet-share-actions'), start = button('建立本班分享連結', () => create(draft), 'pet-primary');
        start.disabled = working || !verified;
        actions.append(start, button('預覽學生看到的畫面', preview));
        card.append(el('h3', `讓 ${className()} 的學生回家也能看寵物`), points, actions);
        return card;
    }
    function paint() {
        if (!panel?.isConnected) return;
        const share = current(), others = Object.entries(shares()).filter(([classId]) => classId !== cid());
        const summary = el('summary');
        summary.append(el('strong', '🔗 分享給學生：回家也能看寵物'), el('span', restoringLogin() ? '確認登入中' : !isTeacher() ? '登入後可用' : share ? '分享中' : '尚未分享', 'pet-share-state' + (share ? ' is-on' : '')));
        const body = el('div', undefined, 'pet-share-body'), intro = el('p', '建立一個連結，學生在家免登入就能看全班寵物。', 'pet-share-intro');
        const ready = isTeacher() && index.uid === uid();
        statusNode = el('p', notice, 'pet-share-status'); statusNode.setAttribute('role', 'status'); statusNode.hidden = !notice;
        if (!ready) body.append(intro);
        if (restoringLogin()) {
            body.append(el('p', '正在確認您的 Google 登入狀態，稍候就會顯示分享設定…', 'pet-share-note'));
        } else if (!isTeacher()) {
            body.append(el('p', authWaitExpired && rememberedGoogle() ? '目前無法確認您的 Google 登入狀態（可能離線）。恢復連線後這裡會自動更新，或重新登入一次。' : '登入 Google 後就能建立連結（只有您能更新或停止）。', 'pet-share-note'));
            if (window.GoogleAuthUI?.login) body.append(button('用 Google 帳號登入', async () => { await window.GoogleAuthUI.login(); window.ClassPets?.render?.(); }, 'pet-primary'));
        } else if (index.uid !== uid() && loadState !== 'error') {
            body.append(el('p', '正在讀取分享狀態…', 'pet-share-note'));
        } else if (index.uid !== uid()) {
            body.append(el('p', '無法讀取分享狀態，請確認網路連線。', 'pet-share-note'), button('重新讀取', refresh));
        } else {
            if (!verified && loadState !== 'loading') {
                const offline = el('p', '目前無法連上雲端，以下是這台裝置上次記錄的分享狀態；恢復連線後才能更新或變更。', 'pet-share-note');
                offline.append(button('重新讀取', refresh, 'pet-share-refresh')); body.append(offline);
            }
            // 主要區：左邊是連結與分享動作，右邊是顯示設定；操作回饋就顯示在連結卡片裡。
            const main = el('div', undefined, 'pet-share-main'), primary = share ? linkCard(share) : startCard();
            primary.append(statusNode); main.append(primary, settingsCard(share || draft)); body.append(main);
            if (others.length) {
                const list = el('section', undefined, 'pet-share-others'); list.append(el('h3', `我分享中的其他班級（${others.length}）`));
                for (const [classId, other] of others) {
                    const row = el('div', undefined, 'pet-share-other'), url = shareUrl(other.id), tools = el('div', undefined, 'pet-share-actions');
                    const copyOther = button('複製連結', () => copy(url, copyOther, `✓ 已複製「${other.className || '班級'}」的連結。`));
                    const stopOther = button('停止分享', () => stop(classId), 'pet-share-danger'); stopOther.disabled = working || !verified;
                    tools.append(copyOther, button('QR Code', () => showQr(url, other.className || '班級')), stopOther);
                    row.append(el('strong', other.className || '未命名班級'), tools); list.append(row);
                }
                body.append(list);
            }
            const privacy = el('details', undefined, 'pet-share-privacy'); privacy.dataset.petKey = 'share-privacy';
            const shown = el('ul', undefined, 'pet-chips pet-share-shown'), hidden = el('ul', undefined, 'pet-chips pet-share-hidden');
            for (const text of ['姓名（依設定）', '寵物與等級', '成長值', '全班圖鑑', '共同任務']) { const li = el('li'); li.append(el('span', '✅', 'pet-chip-icon'), el('span', text)); shown.append(li); }
            for (const text of ['分數', '加扣分紀錄', '作業、聯絡簿']) { const li = el('li'); li.append(el('span', '🚫', 'pet-chip-icon'), el('span', text)); hidden.append(li); }
            privacy.append(el('summary', '學生頁會顯示什麼？'), el('p', '會看到', 'pet-share-label'), shown, el('p', '不會看到', 'pet-share-label'), hidden,
                el('p', '連結外流時，到「連結管理」重新產生，舊連結就失效。', 'pet-share-note'));
            body.append(privacy);
            if (share) {
                // 會讓連結失效的操作收在這裡，避免和日常按鈕擺在一起被誤觸。
                const manage = el('details', undefined, 'pet-share-manage'); manage.dataset.petKey = 'share-manage';
                manage.append(el('summary', '連結管理：重新產生或停止分享'));
                for (const [label, action, note] of [
                    ['重新產生連結', regenerate, '連結外流時使用。舊連結與舊 QR Code 會立即失效，需要把新的再傳給學生。'],
                    ['停止分享', () => stop(cid()), '學生將無法再開啟這個班的寵物頁；班級資料與寵物不受影響，之後可以重新建立。']]) {
                    const row = el('div', undefined, 'pet-share-manage-row'), control = button(label, action, 'pet-share-danger');
                    control.disabled = working || !verified; row.append(control, el('p', note)); manage.append(row);
                }
                body.append(manage);
            }
        }
        if (!statusNode.parentNode) body.append(statusNode);
        // 只重畫面板內容時，保留老師已展開的說明區塊。
        const opened = [...panel.querySelectorAll('details[open][data-pet-key]')].map(node => node.dataset.petKey);
        panel.replaceChildren(summary, body);
        for (const node of panel.querySelectorAll('details[data-pet-key]')) if (opened.includes(node.dataset.petKey)) node.open = true;
    }
    function renderPanel(root) {
        panel = el('details', undefined, 'pet-share'); panel.dataset.petKey = 'share';
        root.append(panel); paint();
        if (isTeacher() && loadedFor !== uid()) refresh();
        // 登入狀態遲遲沒有回報（例如離線且 Firebase 載入失敗）時，不讓面板一直停在「確認中」。
        if (restoringLogin() && !authWaitTimer) authWaitTimer = setTimeout(() => { authWaitExpired = true; paint(); }, 10000);
    }

    // 在學生管理改姓名、座號、增刪或排序學生時不會經過 ClassPets.render，所以另外留意
    // 目前班級「學生／加扣分紀錄」的寫入（與同步狀態偵測相同的疊加攔截，不改變寫入結果）。
    let rosterTimer;
    function watchRoster() {
        const proto = window.Storage?.prototype, original = proto?.setItem;
        if (!original) return;
        proto.setItem = function (key, value) {
            let differs = false;
            try {
                differs = this === localStorage && (key === (window.STUDENTS_KEY || 'students') || key === (window.POINTS_HISTORY_KEY || 'pointsHistory'))
                    && this.getItem(key) !== String(value);
            } catch { /* 寫入照常進行 */ }
            const result = original.call(this, key, value);
            if (differs && current()) {
                clearTimeout(rosterTimer);
                // 等這次存檔（可能連寫數個鍵）結束，確認畫面資料與存檔一致後才比對快照；
                // 其他分頁造成的不一致不會被送出。
                rosterTimer = setTimeout(() => { if (window.ClassPets?.matchesStorage?.()) changed(); }, 300);
            }
            return result;
        };
    }

    watchAuth();
    watchRoster();
    window.addEventListener?.('online', changed);
    window.PetShare = { renderPanel, changed, refresh, publish, create, buildPayload, maskName, shares, NAME_MODES };
})();
