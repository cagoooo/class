/** 班級寵物：成長值只由已存檔獎勵紀錄計算，不複製點數帳本。 */
(function () {
    'use strict';
    const KEY = 'petSettings';
    const pets = { cat: ['🐱', '小貓'], dog: ['🐶', '小狗'], rabbit: ['🐰', '小兔'], panda: ['🐼', '熊貓'], fox: ['🦊', '狐狸'], bear: ['🐻', '小熊'], penguin: ['🐧', '企鵝'], owl: ['🦉', '貓頭鷹'], turtle: ['🐢', '烏龜'], dragon: ['🐲', '小龍'], capybara: ['🦫', '水豚'], axolotl: ['🪸', '六角恐龍'], lion: ['🦁', '獅子'], tiger: ['🐯', '老虎'], elephant: ['🐘', '大象'], giraffe: ['🦒', '長頸鹿'], zebra: ['🦓', '斑馬'], monkey: ['🐒', '猴子'], koala: ['🐨', '無尾熊'], redpanda: ['🐾', '小熊貓'], raccoon: ['🦝', '浣熊'], otter: ['🦦', '水獺'], hedgehog: ['🦔', '刺蝟'], squirrel: ['🐿️', '松鼠'], sheep: ['🐑', '綿羊'], pig: ['🐷', '小豬'], frog: ['🐸', '青蛙'], seal: ['🦭', '海豹'], deer: ['🦌', '小鹿'], unicorn: ['🦄', '獨角獸'] };
    const moods = { normal: '精神飽滿', happy: '開心歡呼', sleepy: '安心休息' };
    const assetBase = document.currentScript?.src ? new URL('../assets/pets/rendered/', document.currentScript.src).href : 'assets/pets/rendered/';
    // 寵物圖放在不隨版本清掉的圖片快取（sw.js ART_CACHE），重新渲染後一定要改這個版本號，老師才會看到新圖。
    // 3.70.0：成熟期改成 Q 版比例（不再小頭大身體、拿掉肌肉般的肩膀圓球），Blender 5.3 重新渲染。
    // 3.71.0：新增第四階段「閃耀」（Lv.8 起，戴皇冠、底座金環、星光；身形與成熟期相同）。
    const PET_ART_REV = '3.71.0';
    function assetName(kind, xp, mood = 'normal') {
        kind = Object.hasOwn(pets, kind) ? kind : 'cat';
        const look = appearance(xp).id;
        if (look === 'egg') return `mystery-egg-${eggStage(xp).id}.webp`;
        mood = look === 'egg' || (!Object.hasOwn(moods, mood) && !Object.hasOwn(reactionMoods, mood)) ? 'normal' : mood;
        if ((mood === 'wave' && stage(xp).level < 3) || (mood === 'curious' && stage(xp).level < 5)) mood = 'normal';
        return `${kind}-${look}-${mood}.webp`;
    }
    function portrait(kind, xp, mood = 'normal') {
        kind = Object.hasOwn(pets, kind) ? kind : 'cat';
        const image = el('img', undefined, 'pet-portrait pet-rendered');
        image.width = 320; image.height = 360; image.loading = 'lazy'; image.decoding = 'async';
        if (xp < 10) { image.classList.add('pet-egg'); image.style.setProperty('--egg-duration', xp < 3 ? '5.6s' : xp < 6 ? '5s' : xp < 9 ? '4.6s' : '4.2s'); }
        if (xp >= 10) { image.classList.add('pet-breathing'); image.style.setProperty('--pet-breath-duration', mood === 'sleepy' ? '6s' : mood === 'happy' ? '3.8s' : '4.6s'); }
        const permittedMood = (mood === 'wave' && stage(xp).level < 3) || (mood === 'curious' && stage(xp).level < 5) ? 'normal' : mood;
        image.alt = xp < 10 ? `神祕寵物蛋・${eggStage(xp).label}` : `${pets[kind][1]}・${appearance(xp).label}・${moods[permittedMood] || reactionMoods[permittedMood] || moods.normal}`;
        image.src = assetBase + assetName(kind, xp, mood) + (xp < 10 ? '?v=3.36.0' : '?v=' + PET_ART_REV);
        image.addEventListener('error', () => {
            if (xp >= 10 && ['cat', 'dog', 'rabbit', 'panda'].includes(kind)) image.replaceWith(vectorPortrait(kind, xp));
            else { const fallback = el('span', appearance(xp).id === 'egg' ? '🥚' : pets[kind][0], 'pet-portrait pet-fallback'); fallback.setAttribute('role', 'img'); fallback.setAttribute('aria-label', image.alt + '（簡易備援圖示）'); image.replaceWith(fallback); }
        }, { once: true });
        return image;
    }
    const reactionMoods = { wave: '開心揮手', curious: '好奇歪頭' };
    const reactionFrames = {
        wobble:['rotate(0)','rotate(-5deg)','rotate(5deg)','rotate(-2deg)','rotate(0)'],
        hop:['translateY(0) scale(1)','translateY(2px) scale(1.04,.96)','translateY(-13px) scale(.98,1.02)','translateY(0) scale(1.04,.96)','scale(1)'],
        float:['translateY(0)','translateY(-9px) rotate(-3deg)','translateY(-6px) rotate(3deg)','translateY(0)'],
        nod:['rotate(0)','rotate(6deg) translateY(2px)','rotate(-3deg)','rotate(0)'],
        swim:['translateX(0)','translateX(-7px) rotate(-5deg)','translateX(7px) rotate(5deg)','translateX(0)'],
        pounce:['scale(1)','scale(1.04,.94) translateY(3px)','translateY(-7px) scale(1.03)','scale(1)'],
        squish:['scale(1)','scale(1.06,.94)','scale(.98,1.025)','scale(1)'],
        greet:['rotate(0)','rotate(-3deg) translateY(-2px)','rotate(3deg) translateY(-2px)','rotate(-2deg)','rotate(0)'],
        peek:['translateX(0)','translateX(4px) rotate(7deg)','translateX(-3px) rotate(-4deg)','translateX(0)']
    };
    const petVoices = {
        cat:['喵～蹭蹭你！','我的小鬍鬚也在打招呼！','一起伸個懶腰吧～'],
        dog:['汪！看到你就好開心！','小爪子擊掌！','我準備好陪你學習了！'],
        rabbit:['蹦蹦！今天也一起努力！','長耳朵聽見你來了！','送你一個小小兔跳！'],
        panda:['竹子時間，慢慢來～','讓我伸個圓滾滾的懶腰！','熊貓式抱抱，接住！'],
        fox:['嘿嘿，被你找到啦！','尾巴蓬鬆得像雲朵！','我有一個好奇的小問題～'],
        bear:['給你一個小熊抱抱！','小熊掌和你擊掌！','陪你慢慢長大～'],
        penguin:['搖搖擺擺，企鵝報到！','小翅膀也能打招呼！','一起排好隊出發！'],
        owl:['咕咕～我在認真聽！','歪個頭，有新發現嗎？','小翅膀伸展一下！'],
        turtle:['慢慢走，也能走很遠！','探出頭，跟你說你好！','一步一步就有進步～'],
        dragon:['小龍展翅，準備出發！','呼～送你一口勇氣！','翅膀準備好迎接挑戰了！'],
        capybara:['水豚陪你放輕鬆～','頭上的橘子也在搖！','慢一點，看看今天的美好！'],
        axolotl:['六角小鰓，搖呀搖！','游過來和你打招呼～','水波裡藏著小小驚喜！'],
        lion:['小獅子精神抖擻！','鬃毛整理好，一起出發！','勇敢試試看，我陪你！'],
        tiger:['小老虎輕輕撲一下！','我的條紋是不是很帥？','準備好迎接新挑戰！'],
        elephant:['長鼻子向你問好！','大耳朵正在聽你說～','踏踏步，穩穩向前走！'],
        giraffe:['伸長脖子看看你！','高高的地方也有新發現！','斑點都在替你加油！'],
        zebra:['斑馬小跑步，出發！','每一道條紋都不一樣喔！','跟著自己的步調走～'],
        monkey:['吱吱！跳起來問好！','尾巴捲起一個小驚喜！','動動腦，想到好點子！'],
        koala:['抱緊緊，慢慢來～','圓耳朵聽見你了！','休息一下，再一起努力！'],
        redpanda:['小熊貓害羞揮揮手！','蓬鬆尾巴陪你轉個彎～','悄悄送你一個微笑！'],
        raccoon:['探個頭，是你呀！','小手手準備好幫忙了！','今天又發現什麼呢？'],
        otter:['小水獺游過來囉！','翻個身，心情亮晶晶！','牽著小手一起努力！'],
        hedgehog:['小刺蝟輕輕縮一下！','放心，我會溫柔打招呼～','小小一步也是進步！'],
        squirrel:['松鼠輕快跳跳！','蓬鬆尾巴也在歡呼！','把今天的好回憶收藏起來！'],
        sheep:['咩～軟綿綿的抱抱！','捲捲毛也跟著搖呀搖～','一起輕輕跳一下！'],
        pig:['小豬開心扭扭！','鼻子動一動，聞到好心情！','哼哼～今天也很期待！'],
        frog:['呱！送你一個小跳躍！','池塘小隊準備好了！','蹲一下，再跳高一點！'],
        seal:['小海豹滑過來囉！','小鰭拍拍，替你加油！','圓滾滾地向你問好！'],
        deer:['小鹿輕輕躍起！','耳朵動一動，我在聽～','沿著小路，一起找新發現！'],
        unicorn:['送你一點彩虹魔法！','獨角亮晶晶，心情也亮晶晶！','你的努力就是小小魔法！']
    };
    function pickDifferent(values, previous) {
        const recent = Array.isArray(previous) ? previous : [previous];
        let choices = values.filter(value => !recent.includes(value));
        if (!choices.length) choices = values.filter(value => value !== recent[recent.length - 1]);
        if (!choices.length) choices = values;
        return choices[Math.floor(Math.random() * choices.length)];
    }
    function interactionFor(kind, xp, previous = {}) {
        const egg = xp < 10;
        kind = Object.hasOwn(pets, kind) ? kind : 'cat';
        const signature = ['rabbit','monkey','squirrel','sheep','frog','deer','unicorn'].includes(kind) ? 'hop' : ['dragon','owl'].includes(kind) ? 'float' : ['turtle','giraffe','raccoon','koala'].includes(kind) ? 'nod' : ['axolotl','otter','seal'].includes(kind) ? 'swim' : ['lion','tiger','elephant','zebra'].includes(kind) ? 'pounce' : ['panda','bear','hedgehog'].includes(kind) ? 'squish' : 'wobble';
        const level = stage(xp).level;
        const actions = ['wobble','hop'];
        if (level >= 3) actions.push(signature,'greet','nod');
        if (level >= 5) actions.push('peek','squish','pounce');
        const action = pickDifferent(egg ? ['wobble','nod','squish','peek'] : [...new Set(actions)], previous.actions || previous.action);
        const lines = egg ? ['咚咚！裡面有動靜～','我正在慢慢準備見面！','輕輕拍拍，我聽見你囉！','猜猜看？先保留小祕密！','每一點努力，都讓見面更接近！'] : [...petVoices[kind],'很高興又見到你！','今天也一起試試看吧！','謝謝你來和我打招呼！'];
        if (level >= 3) lines.push('我長大了！看我新學會的招呼！','和你一起努力，我更有精神了！');
        if (level >= 5) lines.push('一起走過好多挑戰，我會繼續陪你！','今天讓我帶你探索新發現！');
        return { action, text: pickDifferent(lines,previous.texts || previous.text), mood: egg || action === 'wobble' ? 'normal' : action === 'peek' ? 'curious' : action === 'greet' ? 'wave' : action === 'squish' ? 'sleepy' : 'happy' };
    }
    let reducePetMotion = false;
    try { reducePetMotion = localStorage.getItem('petReduceMotion') === 'true'; } catch {}
    const motionReduced = () => reducePetMotion || !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    let petVisibilityObserver;
    const observedPets = new Set();
    function trackPetVisibility(target) {
        target.classList.toggle('pet-motion-reduced', motionReduced());
        if (!window.IntersectionObserver) { target.classList.add('pet-outside'); return; }
        if (!petVisibilityObserver) {
            petVisibilityObserver = new IntersectionObserver(entries => {for (const entry of entries) entry.target.classList.toggle('pet-outside', !entry.isIntersecting);});
            const prune = () => {for (const pet of observedPets) if (!pet.isConnected) {petVisibilityObserver.unobserve(pet);observedPets.delete(pet);}};
            if (window.MutationObserver && document.body) new MutationObserver(prune).observe(document.body,{childList:true,subtree:true});
            document.addEventListener('visibilitychange',()=>{for(const pet of observedPets)pet.classList.toggle('pet-page-hidden',document.hidden);});
        }
        target.classList.add('pet-outside'); target.classList.toggle('pet-page-hidden',document.hidden);
        observedPets.add(target); petVisibilityObserver.observe(target);
    }
    // v3.76.0 左右轉動：Blender 每種寵物、每個階段多渲染一圈角度（normal 表情），合成一張橫向長條圖。
    // v3.76.1 更平滑：一圈 12 格補成 24 格（每格 15 度）；角度用小數連續變化，相鄰兩格淡入淡出交疊；
    //   拖曳時畫面以緩動追上手指、放開有慣性滑行，轉回正面也是緩動，不再一格一格跳。
    // 只有在學生真的開始拖曳（或按方向鍵）時才下載那一張；第 0 格就是原本的正面圖，轉回正面時改回原圖（保留表情）。
    // 樣式全部寫在元素上：老師的瀏覽器可能拿到舊版 css 配新版 js（GitHub Pages 不看 ?v=）。
    const PET_TURN_REV = '3.76.1', TURN_FRAMES = 24;
    const turnBase = assetBase.replace(/rendered\/$/, 'turntable/');
    function enableTurntable(target, picture, kind, xp, markTurned) {
        const look = appearance(xp).id;
        if (look === 'egg') return;
        const N = TURN_FRAMES;
        const url = turnBase + kind + '-' + look + '.webp?v=' + PET_TURN_REV;
        let pos = 0, goal = 0, sheet = null, loading = null, failed = false, layers = null, raf = 0, returnTimer;
        let startX = 0, startGoal = 0, pointerId = null, dragging = false, lastX = 0, lastT = 0, velocity = 0;
        target.style.touchAction = 'pan-y'; // 上下仍可捲動頁面，左右拖曳交給寵物
        const load = () => {
            if (sheet || failed) return Promise.resolve(sheet);
            if (!loading) loading = new Promise(resolve => {
                const img = new Image();
                img.onload = () => { sheet = img; resolve(img); };
                img.onerror = () => { failed = true; resolve(null); };
                img.src = url;
            });
            return loading;
        };
        const makeLayer = () => {
            const layer = document.createElement('span');
            layer.className = 'pet-turntable';
            layer.setAttribute('aria-hidden', 'true');
            Object.assign(layer.style, { position: 'absolute', pointerEvents: 'none', backgroundRepeat: 'no-repeat', zIndex: '1' });
            target.insertBefore(layer, picture.nextSibling);
            return layer;
        };
        const paint = () => {
            if (!sheet || !picture.isConnected) return;
            const p = ((pos % N) + N) % N;
            if (Math.abs(p) < 0.02 || Math.abs(p - N) < 0.02) { // 回到正面：顯示原圖（保留老師選的表情）
                if (layers) layers.forEach(l => { l.style.display = 'none'; });
                picture.style.opacity = '';
                return;
            }
            const w = picture.offsetWidth, h = picture.offsetHeight;
            if (!w || !h) return;
            const fw = Math.min(w, h * 8 / 9), fh = fw * 9 / 8; // 圖是 480×540，照 object-fit: contain 的方式置中
            if (!layers) layers = [makeLayer(), makeLayer()];
            const a = Math.floor(p) % N, b = (a + 1) % N, mix = p - Math.floor(p);
            const common = { display: 'block', left: (picture.offsetLeft + (w - fw) / 2) + 'px', top: (picture.offsetTop + (h - fh) / 2) + 'px',
                width: fw + 'px', height: fh + 'px', backgroundImage: 'url("' + sheet.src + '")', backgroundSize: (fw * N) + 'px ' + fh + 'px' };
            Object.assign(layers[0].style, common, { backgroundPosition: (-a * fw) + 'px 0', opacity: '1' });
            Object.assign(layers[1].style, common, { backgroundPosition: (-b * fw) + 'px 0', opacity: String(mix) });
            picture.style.opacity = '0';
        };
        let lastTick = 0;
        const tick = now => {
            raf = 0;
            if (!target.isConnected) return;
            // 依實際經過時間計算：學校較慢的電腦掉格時，轉動速度與慣性距離仍然一樣
            const dt = lastTick ? Math.min(64, Math.max(1, now - lastTick)) : 16; lastTick = now;
            if (!dragging && Math.abs(velocity) > 0.002 && !motionReduced()) { goal += velocity * dt; velocity *= Math.pow(0.92, dt / 16); } // 放手後慣性滑行
            const diff = goal - pos;
            if (motionReduced() || Math.abs(diff) < 0.01) pos = goal; else pos += diff * (1 - Math.pow(0.7, dt / 16));
            paint();
            if (pos !== goal || (!dragging && Math.abs(velocity) > 0.002 && !motionReduced())) raf = requestAnimationFrame(tick);
            else { lastTick = 0; if (!dragging) scheduleReturn(); }
        };
        const run = () => { if (!raf) raf = requestAnimationFrame(tick); };
        const stopReturn = () => { clearTimeout(returnTimer); };
        const scheduleReturn = () => {
            stopReturn();
            returnTimer = setTimeout(() => {
                const p = ((goal % N) + N) % N;
                velocity = 0;
                goal = goal - p + (p > N / 2 ? N : 0); // 走近的那一邊轉回正面
                if (goal !== pos) { returnTimer = null; run(); }
            }, 4000);
        };
        target.addEventListener('pointerdown', event => {
            if (event.button !== 0 && event.pointerType === 'mouse') return;
            pointerId = event.pointerId; startX = lastX = event.clientX; lastT = event.timeStamp; startGoal = goal; dragging = false;
        });
        target.addEventListener('pointermove', event => {
            if (event.pointerId !== pointerId) return;
            const dx = event.clientX - startX;
            if (!dragging) {
                if (Math.abs(dx) < 8) return;
                dragging = true; stopReturn(); velocity = 0; startX = event.clientX; startGoal = goal;
                load().then(run);
                try { target.setPointerCapture(pointerId); } catch (e) { /* 舊瀏覽器沒有也能轉 */ }
                target.classList.add('pet-turning'); target.style.cursor = 'grabbing';
            }
            const step = Math.max(5, (picture.offsetWidth || 140) / 16); // 拖過約一個半寵物寬轉一整圈
            goal = startGoal + (event.clientX - startX) / step;
            const dt = Math.max(1, event.timeStamp - lastT);
            velocity = velocity * 0.6 + ((event.clientX - lastX) / step / dt) * 0.4; // 每毫秒幾格
            lastX = event.clientX; lastT = event.timeStamp;
            run();
        });
        const end = event => {
            if (event.pointerId !== pointerId) return;
            pointerId = null;
            if (!dragging) return;
            dragging = false; markTurned(); setTimeout(() => { target.classList.remove('pet-turning'); }, 0);
            target.style.cursor = '';
            if (event.timeStamp - lastT > 80) velocity = 0; // 停住才放手就不滑
            velocity = Math.max(-0.06, Math.min(0.06, velocity));
            run();
        };
        target.addEventListener('pointerup', end);
        target.addEventListener('pointercancel', end);
        target.addEventListener('keydown', event => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault(); stopReturn(); velocity = 0;
            goal = Math.round(goal) + (event.key === 'ArrowRight' ? 2 : -2); // 一次轉 30 度
            load().then(run);
        });
        // 電腦用滑鼠拖曳時，瀏覽器預設會把圖片當成「拖放檔案」搶走滑鼠事件
        picture.draggable = false;
        target.addEventListener('dragstart', event => event.preventDefault());
    }
    /** 圖卡式步驟：[[圖示, 標題, 一句說明], ...]，卡片之間有箭頭（v3.76.1）。 */
    function flowCards(items, cls) {
        const list = el('ol', undefined, 'pet-flow' + (cls ? ' ' + cls : ''));
        for (const [icon, title, note] of items) { const li = el('li'); li.append(el('span', icon, 'pet-flow-icon'), el('strong', title), el('small', note)); list.append(li); }
        return list;
    }
    /** 一行一個重點的小標籤：[[圖示, 短句], ...]（v3.76.1）。 */
    function chips(items, cls) {
        const list = el('ul', undefined, 'pet-chips' + (cls ? ' ' + cls : ''));
        for (const [icon, text] of items) { const li = el('li'); li.append(el('span', icon, 'pet-chip-icon'), el('span', text)); list.append(li); }
        return list;
    }
    function interactivePortrait(kind, xp, mood = 'normal', options = {}) {
        const egg = xp < 10;
        kind = Object.hasOwn(pets, kind) ? kind : 'cat';
        let previous = {actions:[],texts:[]}, timer, animation, generation = 0;
        let justTurned = false;
        const picture = portrait(kind,xp,mood), originalSrc = picture.src, originalAlt = picture.alt;
        const target = button(undefined, event => {
            event.stopPropagation();
            if (justTurned) { justTurned = false; return; } // 剛剛是左右拖曳轉動，不算點一下
            const reaction = interactionFor(kind,xp,previous); previous = {actions:[...previous.actions,reaction.action].slice(-3),texts:[...previous.texts,reaction.text].slice(-4)};
            const token = ++generation; clearTimeout(timer); animation?.cancel();
            bubble.textContent = reaction.text; bubble.hidden = false;
            target.dataset.reacting = reaction.action;
            if (!motionReduced() && target.animate) {
                animation = target.animate(reactionFrames[reaction.action].map(transform => ({transform})), {duration:850,easing:'cubic-bezier(.35,0,.2,1)'});
            }
            if (!egg) {
                // Load only the clicked pet's unlocked stage; slow or failed images keep the current portrait.
                const pose = new Image();
                pose.onload = () => {
                    if (token !== generation || !target.isConnected || !picture.isConnected) return;
                    picture.src = pose.src;
                    picture.alt = pets[kind][1] + '・' + appearance(xp).label + '・' + (reactionMoods[reaction.mood] || moods[reaction.mood]);
                };
                pose.src = assetBase + assetName(kind,xp,reaction.mood) + '?v=' + PET_ART_REV;
            }
            timer = setTimeout(() => {
                generation++; bubble.hidden = true; bubble.textContent = ''; delete target.dataset.reacting;
                if (picture.isConnected) { picture.src = originalSrc; picture.alt = originalAlt; }
            },3600);
        }, 'pet-touch');
        target.setAttribute('aria-label',egg ? '和神祕寵物蛋互動' : '和'+pets[kind][1]+'互動，左右方向鍵可以轉動');
        target.title = egg ? '點一下，隨機動作與悄悄話' : '點一下打招呼；按住左右拖曳可以轉一圈看細節';
        const bubble = el('span','','pet-touch-reply');bubble.hidden = true;bubble.setAttribute('role','status');bubble.setAttribute('aria-live','polite');bubble.setAttribute('aria-atomic','true');
        target.append(picture,bubble); trackPetVisibility(target);
        if (!egg) enableTurntable(target, picture, kind, xp, () => { justTurned = true; setTimeout(() => { justTurned = false; }, 400); });
        if (options.reward && !egg) decorate(target, xp);
        return target;
    }
    function setPetMood(id, mood) {
        return change(() => {
            if (!Object.hasOwn(moods, mood)) return fail('請選擇清單中的表情樣態。');
            const next = clone(window.students), student = next.find(s => String(s.id) === String(id));
            if (!student) return fail('學生已不在目前班級。');
            student.classPetMood = mood;
            return commit(next, window.groups, window.pointsHistory);
        }, 'mood');
    }
    function drawPet() {
        const kinds = Object.keys(pets), limit = Math.floor(4294967296 / kinds.length) * kinds.length;
        const random = new Uint32Array(1);
        do { crypto.getRandomValues(random); } while (random[0] >= limit);
        return kinds[random[0] % kinds.length];
    }
    const defaults = () => ({ enabled: false, coinsEnabled: false, rules: [
        { id: 'homework', name: '準時交作業', points: 2, xp: 2 },
        { id: 'help', name: '主動幫忙', points: 2, xp: 2 },
        { id: 'team', name: '小組合作', points: 3, xp: 3 },
        { id: 'tidy', name: '整理環境', points: 2, xp: 2 }
    ] });
    const clone = x => JSON.parse(JSON.stringify(x));
    const uid = () => crypto.randomUUID();
    const cid = () => localStorage.getItem('currentClassId') || 'default';
    const settings = () => { const raw = localStorage.getItem(KEY); return raw ? JSON.parse(raw) : defaults(); };
    const keys = () => [window.STUDENTS_KEY || 'students', window.GROUPS_KEY || 'groups', window.POINTS_HISTORY_KEY || 'pointsHistory'];
    let busy = false;
    let selected = new Set();
    let query = '';
    let selectedRule = '';
    let editingRuleId = null;
    let shopStudent = '', shopProduct = '', shopPage = 0;
    let shopReceipt = '';
    let shopTab = '';                 // 商店目前分頁；空字串代表依設定狀態自動決定
    let productNotice = '';           // 獎勵設定分頁的操作回饋
    const productEdits = new Map();   // 尚未儲存的獎勵修改：id → { name, cost }，重畫時不會遺失
    let collectionCelebration = null;
    let productDraft = { name: '', cost: '10' };
    const PRODUCT_PRESETS = [
        { id: 'sticker', name: '獎勵貼紙一張', cost: 10, icon: '⭐', category: '小禮物' },
        { id: 'bookmark', name: '精美書籤一張', cost: 20, icon: '🔖', category: '小禮物' },
        { id: 'reading', name: '優先挑選班級閱讀書籍', cost: 15, icon: '📚', category: '閱讀時光' },
        { id: 'story', name: '推薦一本故事給全班', cost: 20, icon: '📖', category: '閱讀時光' },
        { id: 'helper', name: '擔任一日小助手', cost: 25, icon: '🙋', category: '課堂角色' },
        { id: 'leader', name: '擔任一次活動主持人', cost: 30, icon: '🎤', category: '課堂角色' },
        { id: 'art', name: '作品展示一週', cost: 30, icon: '🎨', category: '分享舞台' },
        { id: 'sharing', name: '課堂才藝分享五分鐘', cost: 40, icon: '🌟', category: '分享舞台' }
    ];
    const blankRule = () => ({ name: '', points: '2' });
    let ruleDraft = blankRule();
    let onlySelected = false;
    // 瀏覽器不准用本機儲存（無痕、隱私設定）時 getItem 會丟例外：以前整支程式就此停住，學生的寵物分享頁只剩「載入失敗」（v3.74.3）
    const savedViewMode = (() => { try { return localStorage.getItem('petViewMode'); } catch (e) { return null; } })();
    let viewMode = ['compact', 'cards'].includes(savedViewMode) ? savedViewMode : (window.matchMedia?.('(max-width: 600px)').matches ? 'compact' : 'cards');
    let feedbackTimer;
    let expected = null;
    let expectedClass = cid();
    const fingerprint = () => JSON.stringify([...keys(), KEY].map(k => localStorage.getItem(k)));
    function petDetails(details) {
        const profile = window.ClassProfiles?.currentProfile?.();
        return {
            classId: cid(),
            className: profile?.name || '',
            ...(details || {})
        };
    }
    function notifyPet(event, details) {
        try { window.UsageNotify?.pet?.(event, petDetails(details)); } catch (e) { /* 通知不能阻擋主流程 */ }
    }
    function reportPetFailure(operation, error, details) {
        const errorObj = error instanceof Error ? error : new Error(String(error || '寵物操作失敗'));
        const isSnapshotConflict = details?.failureStage === 'stale_snapshot' || /其他分頁|同步中更新/.test(errorObj.message || '');
        if (isSnapshotConflict) {
            const conflictDetails = petDetails({
                ...(details || {}),
                feature: 'pet',
                operation: operation || 'operation',
                petAction: operation || 'operation',
                context: `班級寵物/${operation || '操作'}`
            });
            try {
                if (window.UsageNotify?.syncConflict) {
                    window.UsageNotify.syncConflict(errorObj.message, conflictDetails);
                    return;
                }
            } catch (e) { /* fallback to legacy error path below */ }
            // 尚未更新的頁面仍帶上標準衝突碼，後端會將舊版 error 轉成同步提醒。
            details = { ...(details || {}), failureStage: 'sync-conflict' };
        }
        try {
            if (window.ErrorHandler?.handle) {
                window.ErrorHandler.handle(errorObj, 'STORAGE', `寵物系統/${operation || '操作'}`, {
                    severity: 'critical', silent: true, feature: 'pet', petAction: operation || 'operation',
                    ...petDetails(details)
                });
            } else {
                window.UsageNotify?.petError?.(errorObj.message, operation, petDetails(details));
            }
        } catch (e) { /* 通知失敗不能阻擋主流程 */ }
    }
    function memoryMatchesStorage() {
        const ordered = values => JSON.stringify([...values].sort((a, b) => String(a.id).localeCompare(String(b.id))));
        return keys().every((key, i) => ordered(JSON.parse(localStorage.getItem(key) || '[]')) === ordered([window.students, window.groups, window.pointsHistory][i] || []));
    }
    function prepare({ persistCollection = true } = {}) {
        // 只接受與磁碟一致的記憶體，不能把其他分頁的新快照當作本頁舊資料。
        if (cid() === expectedClass && memoryMatchesStorage()) {
            if (persistCollection) preserveCollection();
            remember();
        }
    }
    const fail = message => { window.alert(message); return false; };
    function xpFor(id, history = window.pointsHistory || [], carry = Number(window.students?.find(s => String(s.id) === String(id))?.petCarryXp) || 0) {
        // 每筆事件只能計算一次；撤銷事件保留在同一本帳本。
        const seen = new Set();
        return Math.max(0, history.reduce((sum, r) => {
            if (String(r.studentId) !== String(id) || !r.petEvent || seen.has(r.id)) return sum;
            seen.add(r.id);
            return sum + (Number.isFinite(r.petXp) ? r.petXp : 0);
        }, carry));
    }
    function coinsFor(id, history = window.pointsHistory || [], carry = Number(window.students?.find(s => String(s.id) === String(id))?.petCarryCoins) || 0) {
        const seen = new Set();
        // 金幣只讀獨立欄位；舊分數、成長值不會被換算成金幣。
        return history.reduce((sum, r) => {
            if (String(r.studentId) !== String(id) || !r.petEvent || seen.has(r.id)) return sum;
            seen.add(r.id);
            return sum + (Number.isSafeInteger(r.coinDelta) ? r.coinDelta : 0);
        }, carry);
    }
    function stage(xp) {
        if (xp < 10) return { level: 0, label: '等待孵化', start: 0, next: 10 };
        const level = 1 + Math.floor((xp - 10) / 20);
        return { level, label: `Lv.${level}`, start: 10 + (level - 1) * 20, next: 10 + level * 20 };
    }
    function eggStage(xp) {
        return xp < 3 ? { id: 'rest', label: '安靜孵育' } : xp < 6 ? { id: 'crack', label: '出現裂紋' } : xp < 9 ? { id: 'splitting', label: '裂縫擴大' } : { id: 'hatching', label: '即將破殼' };
    }
    function appearance(xp) {
        const level = stage(xp).level;
        return level === 0 ? { id: 'egg', label: eggStage(xp).label } : level < 3 ? { id: 'baby', label: '幼年' } : level < 5 ? { id: 'junior', label: '成長' } : level < 8 ? { id: 'grown', label: '成熟' } : { id: 'glory', label: '閃耀' };
    }
    /**
     * 每一級都有看得到的獎勵（v3.66.0）：造型只在 Lv.1／3／5／8 改變，其餘等級補上稱號、配件、星星與光環，
     * Lv.5 以後也繼續有新東西。只是外觀，不影響成長值、金幣與加分規則；依目前等級顯示，和造型一致。
     */
    const LEVEL_TITLES = ['', '新手夥伴', '見習小幫手', '成長小隊員', '班級小隊長', '成熟守護者', '閃耀之星', '勇氣冒險家', '金光守護者', '智慧領航員', '彩虹傳說'];
    const ACCESSORIES = { bow: ['🎀', '蝴蝶結'], medal: ['🎖️', '勳章'], crown: ['👑', '皇冠'] };
    const REWARD_MILESTONES = [{ level: 2, icon: '🎀', label: '蝴蝶結' }, { level: 4, icon: '🎖️', label: '勳章' }, { level: 6, icon: '👑', label: '皇冠＋星星' }, { level: 8, icon: '✨', label: '金色光環' }, { level: 10, icon: '🌈', label: '彩虹光環' }];
    function levelTitle(level) { return level <= 10 ? LEVEL_TITLES[level] || '' : `彩虹傳說 +${level - 10}`; }
    function rewardFor(xp) {
        const level = stage(xp).level;
        if (!level) return null;
        const accessory = level >= 6 ? 'crown' : level >= 4 ? 'medal' : level >= 2 ? 'bow' : null;
        return { level, title: levelTitle(level), accessory, stars: Math.max(0, level - 5), aura: level >= 10 ? 'rainbow' : level >= 8 ? 'gold' : null };
    }
    /** 升到這一級會拿到什麼（提示與升級慶祝共用）。 */
    function levelUnlocks(level) {
        const parts = [];
        if (level === 3 || level === 5) parts.push('新造型與新姿態');
        else if (level === 8) parts.push('閃耀造型（戴上皇冠、全身星光）');
        parts.push(`稱號「${levelTitle(level)}」`);
        const accessory = { 2: 'bow', 4: 'medal', 6: 'crown' }[level];
        if (accessory) parts.push(ACCESSORIES[accessory].join(' '));
        if (level >= 6) parts.push(`⭐ 第 ${level - 5} 顆星星`);
        if (level === 8) parts.push('✨ 金色光環');
        if (level === 10) parts.push('🌈 彩虹光環');
        return parts.join('、');
    }
    /** 把配件、星星、光環疊在寵物圖上；全部是裝飾（aria-hidden），稱號另以文字呈現。 */
    function decorate(host, xp) {
        const reward = rewardFor(xp);
        host.classList.add('pet-reward-host');
        host.querySelectorAll(':scope > .pet-reward-aura, :scope > .pet-reward-accessory, :scope > .pet-reward-stars').forEach(node => node.remove());
        delete host.dataset.aura;
        if (!reward) return host;
        if (reward.aura) { host.dataset.aura = reward.aura; const aura = el('span', undefined, 'pet-reward-aura'); aura.setAttribute('aria-hidden', 'true'); host.prepend(aura); }
        if (reward.accessory) { const badge = el('span', ACCESSORIES[reward.accessory][0], 'pet-reward-accessory'); badge.setAttribute('aria-hidden', 'true'); host.append(badge); }
        if (reward.stars) { const stars = el('span', reward.stars <= 5 ? '⭐'.repeat(reward.stars) : `⭐×${reward.stars}`, 'pet-reward-stars'); stars.setAttribute('aria-hidden', 'true'); host.append(stars); }
        return host;
    }
    function nextUnlockHint(xp) {
        if (xp < 10) return `？ 再累積 ${10 - xp} 成長值，就能孵化並揭曉寵物！`;
        const growth = stage(xp), next = growth.level + 1;
        return `？ 再累積 ${growth.next - xp} 成長值，達到 Lv.${next} 解鎖：${levelUnlocks(next)}！`;
    }
    function milestone(before, after) {
        const from = stage(before).level, to = stage(after).level;
        return to > from ? { type: from === 0 ? 'hatch' : 'level', level: to } : null;
    }
    const COLLECTION_VARIANTS = [
        { xp: 10, level: 1 },
        { xp: 50, level: 3 },
        { xp: 90, level: 5 },
        { xp: 150, level: 8 },
    ];
    const COLLECTION_MILESTONES = [1, 5, 10, 15, 20, 25, 30];
    function profileFor(id) {
        const student = window.students.find(s => String(s.id) === String(id));
        if (!student) return null;
        const xp = xpFor(id), growth = stage(xp), seen = new Set();
        const recent = window.pointsHistory.filter(r => {
            if (String(r.studentId) !== String(id) || !r.petEvent || !r.petXp || seen.has(r.id)) return false;
            seen.add(r.id); return true;
        }).sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0)).slice(0, 10);
        return { name: student.name, nickname: student.petNickname || '', xp, level: growth.level,
            maxLevel: Math.max(growth.level, student.petMaxLevel || 0), hatchedAt: student.petHatchedAt || null,
            remaining: growth.next - xp, recent };
    }
    function renamePet(id, name, origin = cid(), snapshot = fingerprint()) {
        return change(() => {
            if (origin !== cid() || snapshot !== fingerprint()) return fail('資料已更新，請重新開啟成長檔案。');
            name = String(name || '').trim();
            if (name.length > 20) return fail('寵物暱稱最多 20 個字。');
            const next = clone(window.students), student = next.find(s => String(s.id) === String(id));
            if (!student) return false;
            student.petNickname = name;
            return commit(next, window.groups, window.pointsHistory);
        }, 'nickname');
    }
    function dateLabel(value) {
        return value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleDateString('zh-TW') : '尚未記錄';
    }
    function openProfile(id) {
        const profile = profileFor(id); if (!profile) return;
        const origin = cid(), snapshot = fingerprint();
        const dialog = el('dialog', undefined, 'pet-collection pet-profile');
        const close = () => { dialog.close(); dialog.remove(); document.querySelector(`[data-pet-focus="profile-${id}"]`)?.focus(); };
        const title = el('h2', `${profile.name}的寵物成長檔案`); title.id = 'pet-profile-title';
        dialog.setAttribute('aria-labelledby', title.id);
        const header = el('header'); header.append(title, button('關閉檔案', close));
        const body = el('div', undefined, 'pet-collection-body');
        const student = window.students.find(s => String(s.id) === String(id));
        const hero = el('section', undefined, 'pet-profile-hero');
        const displayName = profile.nickname || (profile.level ? pets[student.classPet]?.[1] || '我的寵物' : '神祕寵物蛋');
        const showcase = el('div', undefined, 'pet-profile-showcase');
        showcase.append(el('span', profile.level ? 'Lv.' + profile.level + ' · ' + appearance(profile.xp).label + ' · ' + levelTitle(profile.level) : '等待孵化', 'pet-profile-badge'), interactivePortrait(student.classPet, profile.xp, student.classPetMood, { reward: true }), el('p', '輕點打招呼，按住左右拖曳可以轉一圈', 'pet-profile-caption'));
        const summary = el('div', undefined, 'pet-profile-summary');
        summary.append(el('p', profile.name + '的成長夥伴', 'pet-profile-caption'), el('h3', displayName));
        const stats = el('dl', undefined, 'pet-profile-stats');
        for (const [label, value] of [['成長值', profile.xp], ['最高等級', profile.maxLevel ? 'Lv.' + profile.maxLevel : '尚未孵化']]) { const item=el('div');item.append(el('dt',label),el('dd',String(value)));stats.append(item); }
        const growth = stage(profile.xp), progress = el('progress');progress.max=growth.next-growth.start;progress.value=profile.xp-growth.start;progress.setAttribute('aria-label',profile.level ? '距離下一等級的成長進度' : '孵化進度');
        summary.append(stats, el('p', '距離' + (profile.level ? '下一級' : '孵化') + '還有 ' + profile.remaining + ' 成長值', 'pet-profile-progress-label'), progress, el('p', nextUnlockHint(profile.xp), 'pet-profile-next'), el('p', '首次孵化：' + dateLabel(profile.hatchedAt), 'pet-profile-caption'));
        hero.append(showcase, summary);body.append(hero);
        const form = el('form', undefined, 'pet-profile-form'), label = el('label', '替夥伴取個暱稱');
        const input = el('input'); input.maxLength = 20; input.value = profile.nickname;input.placeholder='最多 20 個字，留白使用原名稱';label.append(input);
        const save = el('button', '儲存暱稱'); save.type = 'submit';save.className='pet-profile-save';
        const feedback=el('p', '', 'pet-profile-feedback');feedback.setAttribute('role','status');
        let editSnapshot=snapshot;
        form.append(label, save,feedback); form.addEventListener('submit', async e => { e.preventDefault(); save.disabled = true;save.textContent='儲存中…';feedback.textContent='';
            if (await renamePet(id, input.value, origin, editSnapshot)) {editSnapshot=fingerprint();summary.querySelector('h3').textContent=input.value.trim() || (profile.level ? pets[student.classPet]?.[1] || '我的寵物' : '神祕寵物蛋');feedback.textContent='✓ 暱稱已儲存';} else feedback.textContent='尚未儲存，請確認提示後重試。';
            save.disabled=false;save.textContent='儲存暱稱'; });
        body.append(form);
        const milestones=el('section',undefined,'pet-profile-section');milestones.append(el('h3','成長里程碑'),el('p','努力留下的足跡，達成後才揭曉新造型。','pet-profile-caption'));
        const stages=el('div',undefined,'pet-profile-stages');
        for (const entry of COLLECTION_VARIANTS) {const reached=profile.maxLevel>=entry.level;const tile=el('div',undefined,'pet-profile-stage'+(reached?' is-unlocked':''));tile.append(el('span',reached?'✓':'？','pet-profile-stage-icon'),el('strong','Lv.'+entry.level),el('span',reached?appearance(entry.xp).label:'達成後揭曉'));stages.append(tile);}
        milestones.append(stages);
        const rewards=el('div',undefined,'pet-profile-stages pet-profile-rewards');
        for (const entry of REWARD_MILESTONES) {const reached=profile.maxLevel>=entry.level;const tile=el('div',undefined,'pet-profile-stage'+(reached?' is-unlocked':''));tile.append(el('span',reached?entry.icon:'？','pet-profile-stage-icon'),el('strong','Lv.'+entry.level),el('span',reached?entry.label:'達成後揭曉'));rewards.append(tile);}
        milestones.append(el('p','每升一級都有新稱號；以下是看得到的配件與光環。','pet-profile-caption'),rewards);body.append(milestones);
        const history=el('section',undefined,'pet-profile-section');history.append(el('h3','最近成長紀錄'),el('p','最近 10 筆成長變動','pet-profile-caption'));
        if (!profile.recent.length) history.append(el('p','每一次努力，都會成為成長的足跡。尚無本期紀錄；封存前明細請查閱備份。','pet-profile-empty'));
        const list=el('ul',undefined,'pet-profile-history');
        for(const record of profile.recent){const item=el('li'),detail=el('div');detail.append(el('strong',record.reason || '獎勵'),el('span',record.timestamp || '日期未記錄'));item.append(detail,el('strong',(record.petXp>0?'+':'')+record.petXp,record.petXp>0?'is-positive':'is-negative'));list.append(item);}
        history.append(list);body.append(history);
        dialog.append(header, body); dialog.addEventListener('cancel', e => { e.preventDefault(); close(); }); document.body.append(dialog); dialog.showModal();
    }
    function collectionProgress(found = collectionFor()) {
        const count = Object.keys(found).length;
        return COLLECTION_MILESTONES.map(target => ({ target, reached: count >= target }));
    }
    function collectionBadges(found) {
        const badges = el('div', undefined, 'pet-milestones');
        for (const {target, reached} of collectionProgress(found)) badges.append(el('span', `${reached ? '✓' : '○'} ${target} 種${target === 30 ? '全圖鑑' : ''}`, reached ? 'is-earned' : ''));
        return badges;
    }
    // 固定向量圖形與白名單色彩；不將學生姓名或輸入文字插入 SVG。
    function vectorPortrait(kind, xp) {
        kind = pets[kind] ? kind : 'cat';
        const look = appearance(xp), grown = look.id === 'grown' || look.id === 'glory', baby = look.id === 'baby';
        const colors = { cat: ['#f5b45f', '#ffe2b5'], dog: ['#b98259', '#f6d7b0'], rabbit: ['#e0c8ed', '#faf1ff'], panda: ['#f6f8fc', '#dce5f2'] };
        const [fur, belly] = colors[kind];
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 160 160'); svg.setAttribute('role', 'img');
        svg.setAttribute('aria-label', `${pets[kind][1]}・${look.label}造型`);
        svg.classList.add('pet-portrait');
        let shape;
        if (look.id === 'egg') {
            shape = `<path d="M80 24C60 24 38 66 38 100a42 42 0 0 0 84 0C122 66 100 24 80 24Z" fill="${belly}" stroke="#586174" stroke-width="3"/><path d="m42 93 16-10 16 14 16-14 17 12 12-7" fill="none" stroke="${fur}" stroke-width="7"/><circle cx="65" cy="64" r="7" fill="${fur}"/><circle cx="99" cy="116" r="8" fill="${fur}"/>`;
        } else {
            const ears = kind === 'cat' ? `<path d="m42 60-4-38 32 22m20 0 32-22-4 38" fill="${fur}" stroke="#586174" stroke-width="3"/>` : kind === 'rabbit' ? `<ellipse cx="59" cy="34" rx="13" ry="30" fill="${fur}"/><ellipse cx="101" cy="34" rx="13" ry="30" fill="${fur}"/><path d="M59 14v32m42-32v32" stroke="#efb8c9" stroke-width="8" stroke-linecap="round"/>` : kind === 'panda' ? '<circle cx="44" cy="46" r="19" fill="#445065"/><circle cx="116" cy="46" r="19" fill="#445065"/>' : `<ellipse cx="41" cy="68" rx="17" ry="32" fill="#895b43"/><ellipse cx="119" cy="68" rx="17" ry="32" fill="#895b43"/>`;
            shape = `<ellipse cx="80" cy="116" rx="${baby ? 28 : 37}" ry="${baby ? 25 : 31}" fill="${fur}" stroke="#586174" stroke-width="2"/><ellipse cx="80" cy="120" rx="19" ry="22" fill="${belly}"/>${ears}<ellipse cx="80" cy="74" rx="${baby ? 46 : 40}" ry="38" fill="${fur}" stroke="#586174" stroke-width="2"/>${kind === 'panda' ? '<ellipse cx="61" cy="72" rx="13" ry="16" fill="#445065"/><ellipse cx="99" cy="72" rx="13" ry="16" fill="#445065"/>' : ''}<circle cx="62" cy="73" r="5" fill="${kind === 'panda' ? '#fff' : '#354158'}"/><circle cx="98" cy="73" r="5" fill="${kind === 'panda' ? '#fff' : '#354158'}"/><ellipse cx="80" cy="88" rx="5" ry="4" fill="#354158"/><path d="M69 94q11 11 22 0" fill="none" stroke="#354158" stroke-width="3" stroke-linecap="round"/><ellipse cx="48" cy="88" rx="8" ry="4" fill="#eea5a1"/><ellipse cx="112" cy="88" rx="8" ry="4" fill="#eea5a1"/>${!baby ? '<path d="M52 105q28 14 56 0l-5 14H57Z" fill="#3d9488"/><path d="m89 117 14 18-17-3Z" fill="#3d9488"/>' : ''}${grown ? '<path d="m80 120 3 7 8 1-6 5 2 8-7-4-7 4 2-8-6-5 8-1Z" fill="#f6c455" stroke="#8f6b1c"/>' : ''}`;
        }
        svg.innerHTML = `<ellipse cx="80" cy="149" rx="48" ry="6" fill="#d9e5e4"/>${shape}`;
        return svg;
    }
    /**
     * 孵化瞬間的短動畫：沿用 Blender 渲染的蛋與寵物圖，蛋搖晃後沿裂縫分成上下兩半飛開，寵物彈出。
     * 兩張圖都載好才開始播（最多等 1.5 秒）；減少動態設定時 CSS 直接顯示寵物。
     */
    function hatchStage(kind, xp) {
        const stage = el('div', undefined, 'pet-hatch-stage');
        const holder = el('div', undefined, 'pet-hatch-pet');
        const pet = portrait(kind, xp, 'happy'); pet.loading = 'eager'; holder.append(pet);
        const egg = portrait(kind, 9); egg.loading = 'eager'; egg.classList.remove('pet-egg'); egg.classList.add('pet-hatch-egg');
        egg.alt = ''; egg.setAttribute('aria-hidden', 'true');
        const shells = ['top', 'bottom'].map(side => {
            const shell = el('img', undefined, `pet-portrait pet-rendered pet-hatch-shell pet-hatch-${side}`);
            shell.src = egg.src; shell.alt = ''; shell.width = 320; shell.height = 360; shell.setAttribute('aria-hidden', 'true');
            shell.addEventListener('error', () => shell.remove(), { once: true });
            return shell;
        });
        const burst = el('div', undefined, 'pet-hatch-burst'); burst.setAttribute('aria-hidden', 'true');
        for (let i = 0; i < 8; i++) { const spark = el('i'); spark.style.setProperty('--angle', `${i * 45 + 22}deg`); burst.append(spark); }
        stage.append(holder, egg, ...shells, burst);
        const ready = img => img.complete ? Promise.resolve() : new Promise(done => { img.addEventListener('load', done, { once: true }); img.addEventListener('error', done, { once: true }); });
        Promise.race([Promise.all([ready(egg), ready(pet)]), new Promise(done => setTimeout(done, 1500))]).then(() => stage.classList.add('is-playing'));
        return stage;
    }
    function celebrate(events) {
        if (!events.length || !document.body) return;
        document.getElementById('pet-growth-feedback')?.remove(); clearTimeout(feedbackTimer);
        const box = el('aside', undefined, 'pet-growth-feedback'); box.id = 'pet-growth-feedback';
        const hatch = events.filter(e => e.type === 'hatch').length;
        const title = events.length === 1 ? (events[0].blindOpened ? `${events[0].name}開出了${pets[events[0].kind][1]}！` : `${events[0].name}的寵物${hatch ? '孵化了！' : '升級了！'}`) : `${hatch ? `${hatch} 隻孵化` : ''}${hatch && hatch < events.length ? '、' : ''}${events.length > hatch ? `${events.length - hatch} 隻升級` : ''}！`;
        const message = el('div'); message.setAttribute('role', 'status'); message.setAttribute('aria-live', 'polite');
        const unlockedHint = events.length === 1 && events[0].type === 'level' ? `獲得${levelUnlocks(events[0].level)}！` : '一起繼續成長！';
        message.append(el('strong', title), el('p', events.length === 1 ? `${appearance(events[0].xp).label} · Lv.${events[0].level}，${unlockedHint}` : '這次努力已存本機，到班級寵物查看新造型。'));
        box.append(events[0].type === 'hatch' ? hatchStage(events[0].kind, events[0].xp) : decorate(el('span', undefined, 'pet-reward-celebrate'), events[0].xp).appendChild(portrait(events[0].kind, events[0].xp, 'happy')).parentNode, message, button('關閉', () => { clearTimeout(feedbackTimer); box.remove(); }));
        if(projectionMode && events.length>1) {const names=el('p',events.map(e=>e.name).join('、'),'pet-batch-names');box.append(names);box.classList.add('pet-projection-feedback');}
        document.body.append(box); feedbackTimer = setTimeout(() => box.remove(), 8000);
    }
    function remember() { expected = fingerprint(); expectedClass = cid(); }
    function fresh() {
        return expectedClass === cid() && expected === fingerprint();
    }
    function redraw() {
        window.renderStudents?.(); window.renderGroups?.(); window.renderPointsHistory?.(); window.renderPointsStudentList?.();
        render();
    }
    async function change(action, operation = 'operation') {
        if (busy) return false;
        busy = true;
        try {
            const execute = () => {
                if (!fresh()) {
                    const error = new Error('資料已在其他分頁或同步中更新');
                    reportPetFailure(operation, error, { failureStage: 'stale_snapshot' });
                    return fail('資料已在其他分頁或同步中更新，請重新整理後再操作。');
                }
                return action();
            };
            return navigator.locks ? await navigator.locks.request('class-pets-' + expectedClass, execute) : execute();
        } catch (e) {
            console.error('[ClassPets]', e);
            reportPetFailure(operation, e, { failureStage: 'exception' });
            return fail('這次操作未完成，請確認資料與儲存空間後再試。');
        } finally { busy = false; render(); }
    }
    function collectionFor(roster = window.students || [], history = window.pointsHistory || [], config = settings()) {
        const found = {};
        for (const kind of Object.keys(pets)) {
            if (config.collection?.[kind]) {
                const saved = config.collection[kind];
                // 舊版只記錄種類，視為至少解鎖孵化後的 Lv.1；之後的階段必須
                // 由班級中實際達成過的寵物等級逐步留下紀錄。
                found[kind] = {
                    discoveredAt: saved.discoveredAt || null,
                    maxLevel: Math.max(1, Number(saved.maxLevel) || 0),
                };
            }
        }
        for (const student of roster) {
            const xp = xpFor(student.id, history, Number(student.petCarryXp) || 0);
            if (!student.classPetRevealed && xp < 10) continue;
            const kind = Object.hasOwn(pets, student.classPet) ? student.classPet : 'cat';
            if (!found[kind]) found[kind] = { discoveredAt: student.petHatchedAt || null, maxLevel: 0 };
            found[kind].maxLevel = Math.max(found[kind].maxLevel || 0, stage(xp).level, 1);
        }
        return Object.fromEntries(Object.keys(pets).filter(kind => found[kind]).map(kind => [kind, found[kind]]));
    }
    function collectionStagesFor(kind, collection = collectionFor()) {
        const maxLevel = Math.max(0, Number(collection[kind]?.maxLevel) || 0);
        return COLLECTION_VARIANTS.map(variant => ({ ...variant, unlocked: maxLevel >= variant.level }));
    }
    function preserveCollection() {
        const config = settings(), collection = collectionFor();
        if (!Object.keys(collection).length || JSON.stringify(config.collection || {}) === JSON.stringify(collection)) return true;
        return SafeStorage.set(KEY, JSON.stringify({ ...config, collection }), { context: '班級圖鑑解鎖紀錄' });
    }
    function openCollection() {
        const found = collectionFor(), count = Object.keys(found).length;
        const dialog = el('dialog', undefined, 'pet-collection pet-atlas');
        const header = el('header'), title = el('h2', '全班收集圖鑑'); title.id = 'pet-collection-title';
        dialog.setAttribute('aria-labelledby', title.id);
        header.append(title, button('關閉圖鑑', () => { dialog.close(); dialog.remove(); }));
        const content = el('div', undefined, 'pet-collection-body');
        const progress = el('p', `已收集 ${count} / ${Object.keys(pets).length} 種`); progress.setAttribute('role', 'status');
        const bar = el('progress'); bar.max = Object.keys(pets).length; bar.value = count; bar.setAttribute('aria-label', '全班圖鑑收集進度');
        const grid = el('div', undefined, 'pet-collection-grid');
        Object.entries(pets).forEach(([kind, [, name]], index) => {
            const number = String(index + 1).padStart(2, '0');
            if (!found[kind]) {
                const locked = el('div', undefined, 'pet-collection-locked');
                locked.append(el('small', `No.${number}`), el('span', '？'), el('strong', '未發現'));
                grid.append(locked); return;
            }
            const tile = button(undefined, () => showDetail(kind, number), 'pet-collection-unlocked');
            tile.setAttribute('aria-label', `查看已解鎖圖鑑：${name}`);
            tile.append(el('small', `No.${number} · 已發現`), portrait(kind, 10), el('strong', name),el('span','查看成長故事 →','pet-atlas-card-hint')); grid.append(tile);
        });
        const intro = el('p', count === Object.keys(pets).length ? '全圖鑑收集完成！這是全班一起累積的成果。' : '同學孵化或班級收藏蛋發現新種類，就能解鎖一格！未發現的寵物保留神祕；進化造型仍須由同學的寵物達到對應等級才會揭開。');
        const overview=el('section',undefined,'pet-atlas-overview');
        overview.append(el('p','一起發現，慢慢集滿','pet-atlas-eyebrow'),el('h3','我們班的寵物收藏'),progress,bar,intro,collectionBadges(found));
        const next = COLLECTION_MILESTONES.find(target => target > count);
        overview.append(el('strong', next ? '再發現 '+(next-count)+' 種，就達成 '+next+' 種收藏里程碑！' : '30 種收藏里程碑已全部完成！','pet-collection-next'));
        const recent = el('section',undefined,'pet-recent-discoveries'); recent.append(el('h3','最近發現'));
        const discoveries = Object.entries(found).filter(([,value])=>value.discoveredAt && Number.isFinite(Date.parse(value.discoveredAt))).sort((a,b)=>Date.parse(b[1].discoveredAt)-Date.parse(a[1].discoveredAt)).slice(0,5);
        for(const [kind,value] of discoveries) recent.append(el('p',pets[kind][1]+' · 首次發現 '+dateLabel(value.discoveredAt)));
        if(!discoveries.length)recent.append(el('p',count ? '已有收藏，但舊紀錄沒有首次發現日期；不推測日期。' : '第一次孵化後，這裡會記下全班的新發現。'));
        overview.append(recent);
        const filters=el('div',undefined,'pet-atlas-filters');filters.setAttribute('role','group');filters.setAttribute('aria-label','篩選圖鑑');
        const empty=el('p','還沒有發現寵物，第一次孵化就能點亮圖鑑！','pet-atlas-empty');empty.hidden=true;
        for(const [mode,label] of [['all','全部 30'],['found','已發現 '+count],['unknown','未發現 '+(30-count)]]) {
            const control=button(label,()=>{for(const b of filters.children)b.setAttribute('aria-pressed',String(b===control));for(const tile of grid.children)tile.hidden=mode==='found'?tile.classList.contains('pet-collection-locked'):mode==='unknown'?tile.classList.contains('pet-collection-unlocked'):false;empty.hidden=mode!=='found'||count!==0;},'');
            control.setAttribute('aria-pressed',String(mode==='all'));filters.append(control);
        }
        function showGrid() { content.classList.remove('pet-atlas-detail');content.replaceChildren(overview, filters, empty, grid);content.scrollTop=0; }
        function showDetail(kind, number) {
            const holders = (window.students || []).filter(s => s.classPet === kind && (s.classPetRevealed || xpFor(s.id) >= 10)).length;
            const variants = el('div', undefined, 'pet-collection-variants');
            const unlocked = collectionStagesFor(kind, found);
            unlocked.forEach(({ xp, level, unlocked: isUnlocked }) => {
                const figure = el('figure', undefined, isUnlocked ? '' : 'pet-collection-stage-locked');
                if (isUnlocked) figure.append(interactivePortrait(kind, xp), el('figcaption', `${appearance(xp).label}・Lv.${level}`));
                else figure.append(el('div', '？', 'pet-collection-stage-mask'), el('figcaption', `Lv.${level}・達成後解鎖`));
                variants.append(figure);
            });
            const moodsRow = el('div', undefined, 'pet-collection-variants');
            for (const [mood, label] of Object.entries(moods)) { const figure = el('figure'); figure.append(interactivePortrait(kind, 10, mood), el('figcaption', label)); moodsRow.append(figure); }
            const maxLevel = Math.max(...unlocked.filter(v => v.unlocked).map(v => v.level), 1);
            for (const [mood,xp,level] of [['wave',50,3],['curious',90,5]]) {
                const figure = el('figure',undefined,maxLevel < level ? 'pet-collection-stage-locked' : '');
                if (maxLevel >= level) figure.append(portrait(kind,xp,mood),el('figcaption',`${reactionMoods[mood]}・Lv.${level}`));
                else figure.append(el('div','？','pet-collection-stage-mask'),el('figcaption',`Lv.${level}・新姿態待解鎖`));
                moodsRow.append(figure);
            }
            content.replaceChildren(button('← 返回收集進度', () => {showGrid();grid.querySelector('[aria-label="查看已解鎖圖鑑：'+pets[kind][1]+'"]').focus();}), el('h3', `No.${number} ${pets[kind][1]}`), el('p', `全班已解鎖・目前 ${holders} 位同學擁有；最高已達 Lv.${maxLevel}。已解鎖紀錄不因扣分或學生離班而消失。`), variants, el('h3', '基本表情與等級姿態'), moodsRow);
            content.classList.add('pet-atlas-detail');
            content.append(el('p', `首次發現：${dateLabel(found[kind].discoveredAt)}`, 'pet-atlas-date'));content.scrollTop=0;
            content.querySelector('button').focus();
        }
        showGrid(); dialog.append(header, content); document.body.append(dialog);
        dialog.addEventListener('cancel', () => dialog.remove()); dialog.showModal();
    }
    function commit(nextStudents, nextGroups, nextHistory) {
        const previousCount = Object.keys(collectionFor()).length;
        nextStudents = nextStudents.map(s => ({ ...s, petMaxLevel: Math.max(s.petMaxLevel || 0, stage(xpFor(s.id, nextHistory, Number(s.petCarryXp) || 0)).level) }));
        const values = [nextStudents, nextGroups, nextHistory];
        const config = settings(), collection = collectionFor(nextStudents, nextHistory, config);
        const writes = keys().map((k, i) => [k, JSON.stringify(values[i])]);
        if (Object.keys(collection).length) writes.push([KEY, JSON.stringify({ ...config, collection })]);
        if (!SafeStorage.write(writes, {
            context: '寵物獎勵與班級分數', feature: 'pet', petAction: 'save',
            classId: cid(), className: window.ClassProfiles?.currentProfile?.()?.name || ''
        })) return false;
        window.students = nextStudents; window.groups = nextGroups; window.pointsHistory = nextHistory;
        const newCount = Object.keys(collection).length;
        if (COLLECTION_MILESTONES.some(n => previousCount < n && n <= newCount)) collectionCelebration = { classId: cid(), count: newCount };
        remember(); redraw();
        return true;
    }
    async function award(ids, points, reason, xpOverride, batchId = uid(), coinsOverride) {
        return change(() => {
            if (!Number.isInteger(points) || points === 0 || Math.abs(points) > 1000) return fail('分數請填寫 -1000 到 1000 的非零整數。');
            const config = settings();
            const xp = config.enabled && points > 0 ? (xpOverride ?? points) : 0;
            const coins = config.coinsEnabled && points > 0 ? (coinsOverride ?? points) : 0;
            if (!Number.isInteger(xp) || xp < 0 || xp > 1000) return fail('成長值請填寫 0 到 1000 的整數。');
            if (!Number.isInteger(coins) || coins < 0 || coins > 1000) return fail('金幣請填寫 0 到 1000 的整數。');
            if (window.pointsHistory.some(r => r.petBatch === batchId)) return false;
            const unique = [...new Set(ids.map(String))];
            if (!unique.length || unique.some(id => !window.students.some(s => String(s.id) === id))) return fail('請選擇目前班級的學生。');
            const ss = clone(window.students), gg = clone(window.groups), hh = clone(window.pointsHistory);
            const events = [];
            const now = new Date();
            unique.forEach(id => {
                const s = ss.find(s => String(s.id) === id);
                const before = xpFor(id), after = before + xp;
                let blindOpened = false;
                if (!s.classPetRevealed && before >= 10) {
                    // 已孵化的舊版資料保留原本寵物，不重抽。
                    s.classPet = Object.hasOwn(pets, s.classPet) ? s.classPet : 'cat'; s.classPetRevealed = true;
                }
                if (!s.classPetRevealed && before < 10 && after >= 10) {
                    s.classPet = drawPet(); s.classPetRevealed = true; blindOpened = true;
                    s.petHatchedAt = now.toISOString();
                }
                const event = milestone(before, after);
                if (event) events.push({ ...event, name: s.name, kind: s.classPet, xp: after, blindOpened });
                s.points = (Number(s.points) || 0) + points;
                const g = gg.find(g => g.members.some(m => String(m.id) === id));
                if (g) g.score = (Number(g.score) || 0) + points;
                hh.unshift({ id: uid(), createdAtMs: Math.max(now.getTime(), (window.PointsReset?.lastResetId(hh) || 0) + 1), studentId: s.id, studentName: s.name,
                    points, reason: String(reason || '自訂加扣分').slice(0, 80), date: now.toLocaleDateString('zh-TW'),
                    timestamp: now.toLocaleString('zh-TW', { hour12: false }), petEvent: true, petXp: xp, coinDelta: coins,
                    petBatch: batchId, petGroupId: g?.id ?? null });
            });
            if (!commit(ss, gg, hh)) return false;
            selected.clear(); onlySelected = false; render();
            celebrate(events);
            notifyPet('reward', {
                count: unique.length, points, xp, coins,
                reason: String(reason || '自訂加扣分').slice(0, 80),
            });
            const hatches = events.filter(e => e.type === 'hatch');
            const levelUps = events.filter(e => e.type === 'level');
            if (hatches.length) notifyPet('hatch', {
                count: hatches.length,
                kinds: hatches.map(e => pets[e.kind]?.[1]).filter(Boolean),
                level: 1,
            });
            if (levelUps.length) notifyPet('level_up', {
                count: levelUps.length,
                level: Math.max(...levelUps.map(e => e.level)),
            });
            if (typeof NotificationSystem !== 'undefined') NotificationSystem.success(`已存本機 · ${unique.length} 人${xp ? `，每人成長 +${xp}` : ''}${coins ? `、金幣 +${coins}` : ''}`);
            return true;
        }, 'reward');
    }
    async function undo(ids) {
        return change(() => {
            const hh = clone(window.pointsHistory), ss = clone(window.students), gg = clone(window.groups);
            const originals = hh.filter(r => ids.includes(r.id) && r.petEvent && !r.petReverses);
            if (originals.some(r => r.petShopType)) return fail('商店兌換請使用退幣功能。');
            const deductions = new Map();
            originals.forEach(r => deductions.set(String(r.studentId), (deductions.get(String(r.studentId)) || 0) + (r.coinDelta || 0)));
            if ([...deductions].some(([id, amount]) => coinsFor(id) < amount)) return fail('金幣已用於兌換，請先退回相關兌換，再撤銷獎勵。');
            if (!originals.length || originals.some(r => hh.some(x => x.petReverses === r.id))) return fail('這筆獎勵已撤銷，請重新查看紀錄。');
            if (originals.some(r => !ss.some(s => String(s.id) === String(r.studentId)))) return fail('學生已不在目前名單，無法撤銷；原紀錄仍保留。');
            const reset = Math.max(0, ...hh.filter(r => r.type === 'reset').map(r => Number(r.createdAtMs || r.id) || 0));
            const now = new Date(), batch = uid();
            originals.forEach(r => {
                // 重置前的分數已歸零，只沖回成長值，不再扣一次班級分數。
                const points = Number(r.createdAtMs || r.id) > reset ? -r.points : 0;
                const s = ss.find(s => String(s.id) === String(r.studentId));
                if (!s.classPetRevealed && xpFor(s.id) >= 10) { s.classPet = Object.hasOwn(pets, s.classPet) ? s.classPet : 'cat'; s.classPetRevealed = true; }
                s.points = (Number(s.points) || 0) + points;
                const g = gg.find(g => g.id === r.petGroupId);
                if (g) g.score = (Number(g.score) || 0) + points;
                hh.unshift({ id: uid(), createdAtMs: now.getTime(), studentId: s.id, studentName: s.name,
                    points, reason: '撤銷：' + r.reason, date: now.toLocaleDateString('zh-TW'), timestamp: now.toLocaleString('zh-TW', { hour12: false }),
                    petEvent: true, petXp: -r.petXp, coinDelta: -(r.coinDelta || 0), petBatch: batch, petReverses: r.id, petGroupId: r.petGroupId });
            });
            const ok = commit(ss, gg, hh);
            if (ok) notifyPet('undo', {
                count: originals.length,
                points: originals.reduce((sum, r) => sum + (Number(r.points) || 0), 0),
                xp: originals.reduce((sum, r) => sum + (Number(r.petXp) || 0), 0),
                coins: originals.reduce((sum, r) => sum + (Number(r.coinDelta) || 0), 0),
            });
            return ok;
        }, 'undo');
    }
    function el(tag, text, cls) {
        const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e;
    }
    function button(text, action, cls) { const b = el('button', text, cls); b.type = 'button'; b.addEventListener('click', action); return b; }
    function confirmAction(message) {
        return new Promise(resolve => {
            const dialog = el('dialog', undefined, 'pet-confirm');
            const title = el('h3', '確認獎勵操作'); title.id = 'pet-confirm-title';
            dialog.setAttribute('aria-labelledby', title.id);
            const finish = value => { dialog.close(); dialog.remove(); resolve(value); };
            const actions = el('div', undefined, 'pet-tools');
            actions.append(button('取消', () => finish(false)), button('確定', () => finish(true), 'pet-primary'));
            dialog.append(title, el('p', message), actions);
            dialog.addEventListener('cancel', e => { e.preventDefault(); finish(false); });
            document.body.append(dialog); dialog.showModal(); actions.querySelector('button').focus();
        });
    }
    function saveSettings(config, notification = {}) {
        return change(() => {
            if (!SafeStorage.set(KEY, JSON.stringify(config), {
                context: '寵物獎勵設定', feature: 'pet', petAction: 'settings',
                classId: cid(), className: window.ClassProfiles?.currentProfile?.()?.name || ''
            })) return false;
            remember(); render();
            notifyPet('settings', notification);
            return true;
        }, 'settings');
    }
    function taipeiDay() { return new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' }); }
    function questProgress(quest) {
        const seen = new Set();
        return (quest.events || []).reduce((sum, event) => {
            if (seen.has(event.id)) return sum;
            seen.add(event.id); return sum + event.amount;
        }, 0);
    }
    function questAvailable(quest) {
        const today = taipeiDay();
        return !quest.claimedAt && !quest.archivedAt && (!quest.startDate || quest.startDate <= today) && (!quest.endDate || quest.endDate >= today);
    }
    function saveQuestChange(mutator, action) {
        return change(() => {
            const config = clone(settings()), before = Object.keys(collectionFor()).length;
            if (!config.quests) config.quests = []; if (!config.collectionEggs) config.collectionEggs = [];
            if (!mutator(config)) return false;
            if (!SafeStorage.set(KEY, JSON.stringify(config), { context: '班級任務與收藏蛋', feature: 'pet', petAction: 'quest', classId: cid() })) return false;
            const after = Object.keys(collectionFor(window.students, window.pointsHistory, config)).length;
            if (COLLECTION_MILESTONES.some(n => before < n && n <= after)) collectionCelebration = { classId: cid(), count: after };
            remember(); render(); notifyPet('settings', { action });
            return true;
        }, 'quest');
    }
    function createQuest(values, id = uid()) {
        return saveQuestChange(config => {
            const name = String(values.name || '').trim(), target = Number(values.target);
            const startDate = values.startDate || '', endDate = values.endDate || '';
            const validDay = value => !value || /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
            if (!name || name.length > 40 || !Number.isSafeInteger(target) || target < 1 || target > 100 || !validDay(startDate) || !validDay(endDate) || startDate && endDate && startDate > endDate) return fail('請填任務名稱、1～100 次目標及有效的起迄日期。');
            if (config.quests.some(q => q.id === id)) return false;
            if (config.quests.length >= 200) return fail('本班任務已達 200 筆，請先備份並聯絡管理者協助整理。');
            config.quests.push({ id, name, target, startDate, endDate, createdAt: new Date().toISOString(), events: [] });
            return true;
        }, '新增全班任務');
    }
    function contributeQuest(id, note = '老師確認全班完成一次', requestId = uid()) {
        return saveQuestChange(config => {
            const quest = config.quests.find(q => q.id === id);
            if (!quest || !questAvailable(quest)) return fail('任務未開始、已到期或已結束，未增加進度。');
            if (quest.events.some(e => e.id === requestId)) return false;
            if (questProgress(quest) >= quest.target) return false;
            if (quest.events.length >= 500) return fail('任務紀錄已達上限，請保留紀錄並建立新任務。');
            quest.events.push({ id: requestId, amount: 1, note: String(note).trim().slice(0, 80) || '老師確認全班完成一次', at: new Date().toISOString() });
            return true;
        }, '更新全班任務進度');
    }
    function undoQuestContribution(id, eventId) {
        return saveQuestChange(config => {
            const quest = config.quests.find(q => q.id === id);
            if (!quest || quest.claimedAt || quest.archivedAt) return fail('任務已結案或領獎，不能撤銷進度；原紀錄保留。');
            const event = quest.events.find(e => e.id === eventId && e.amount === 1);
            if (!event || quest.events.some(e => e.reverses === eventId)) return false;
            quest.events.push({ id: uid(), amount: -1, reverses: eventId, note: '老師撤銷一次誤記進度', at: new Date().toISOString() });
            return true;
        }, '撤銷全班任務進度');
    }
    function claimQuest(id) {
        return saveQuestChange(config => {
            const quest = config.quests.find(q => q.id === id);
            if (!quest || quest.claimedAt || quest.archivedAt || questProgress(quest) < quest.target || config.collectionEggs.some(egg => egg.id === id)) return false;
            const now = new Date().toISOString(); quest.claimedAt = now;
            config.collectionEggs.push({ id, questName: quest.name, earnedAt: now });
            return true;
        }, '全班任務領取收藏蛋');
    }
    function archiveQuest(id) {
        return saveQuestChange(config => {
            const quest = config.quests.find(q => q.id === id);
            if (!quest || quest.archivedAt || quest.claimedAt) return false;
            quest.archivedAt = new Date().toISOString(); return true;
        }, '結束全班任務');
    }
    async function hatchCollectionEgg(id) {
        let kind;
        const ok = await saveQuestChange(config => {
            const egg = config.collectionEggs.find(e => e.id === id);
            if (!egg || egg.kind) return false;
            kind = drawPet(); const now = new Date().toISOString();
            egg.kind = kind; egg.openedAt = now;
            config.collection = collectionFor(window.students, window.pointsHistory, config);
            if (!config.collection[kind]) config.collection[kind] = { discoveredAt: now, maxLevel: 1 };
            return true;
        }, '揭曉班級收藏蛋');
        if (ok) {
            notifyPet('hatch', { count: 1, kinds: [pets[kind][1]], level: 1, reason: '班級收藏蛋' });
            window.NotificationSystem?.success?.(`班級收藏蛋開出了${pets[kind][1]}！已加入全班圖鑑。`);
        }
        return ok;
    }
    function renderQuests(root) {
        const config = settings(), origin = cid(), snapshot = fingerprint();
        const panel = el('details', undefined, 'pet-quests'); panel.dataset.petKey = 'quests';
        panel.append(el('summary', '🤝 全班共同任務與收藏蛋'));
        panel.append(flowCards([['📝','建立任務','例：整潔比賽 5 次'],['✅','全班做到','按一次「＋1」'],['🥚','達標領蛋','開出的寵物加進全班圖鑑']], 'pet-quest-flow'));
        panel.append(el('p', '收藏蛋屬於全班：不扣金幣，也不會換掉學生自己的寵物。', 'pet-guide-note'));
        const guard = async (message, action) => {
            if (!await confirmAction(message)) return;
            if (origin !== cid() || snapshot !== fingerprint()) return fail('班級或資料已更新，請重新確認任務。');
            await action();
        };
        const create = el('details'); create.dataset.petKey = 'quest-create'; create.append(el('summary', '＋ 建立全班任務'));
        const form = el('form', undefined, 'pet-quest-form');
        const fields = {};
        for (const [key, text, type] of [['name','任務名稱','text'],['target','目標次數（1～100）','number'],['startDate','開始日期（可留白）','date'],['endDate','截止日期（可留白）','date']]) {
            const label = el('label', text), input = el('input'); input.type = type; fields[key] = input;
            if (key === 'name') { input.maxLength = 40; input.required = true; }
            if (key === 'target') { input.min = 1; input.max = 100; input.step = 1; input.value = '5'; input.required = true; }
            label.append(input); form.append(label);
        }
        form.append(el('p', '達標獎勵：1 顆班級收藏蛋（原寵物保留）'));
        const submit = el('button','建立任務'); submit.type = 'submit'; form.append(submit);
        form.addEventListener('submit', async e => {
            e.preventDefault(); submit.disabled = true;
            if (origin !== cid() || snapshot !== fingerprint()) { fail('班級或資料已更新，請重新填寫任務。'); submit.disabled = false; return; }
            const ok = await createQuest(Object.fromEntries(Object.entries(fields).map(([key,input]) => [key,input.value])));
            if (!ok) submit.disabled = false;
        }); create.append(form); panel.append(create);
        const active = el('div', undefined, 'pet-quest-list'), history = el('details'); history.dataset.petKey = 'quest-history'; history.append(el('summary','已領獎／已結束任務紀錄'));
        for (const quest of [...(config.quests || [])].reverse()) {
            const card = el('article', undefined, 'pet-quest-card'), progress = questProgress(quest), available = questAvailable(quest);
            const status = quest.claimedAt ? '已領獎' : quest.archivedAt ? '已結束' : progress >= quest.target ? '已達標，待領蛋' : quest.startDate && quest.startDate > taipeiDay() ? '尚未開始' : quest.endDate && quest.endDate < taipeiDay() ? '已到期' : '一起努力中';
            card.dataset.state = quest.claimedAt ? 'done' : progress >= quest.target ? 'ready' : 'active';
            card.append(el('h3', quest.name), el('p', `${status} · ${progress} / ${quest.target} 次`), el('p', `${quest.startDate || '不限起日'} ～ ${quest.endDate || '無期限'} · 獎勵：班級收藏蛋 1 顆`));
            const bar = el('progress'); bar.max = quest.target; bar.value = progress; bar.setAttribute('aria-label', quest.name+'進度'); card.append(bar, el('strong', progress >= quest.target ? '🎉 全班達標！' : '再完成 '+(quest.target-progress)+' 次，就能領取收藏蛋', 'pet-quest-next'));
            const actions = el('div', undefined, 'pet-tools');
            if (available && progress < quest.target) actions.append(button('確認完成一次 ＋1', () => guard(`確認全班完成「${quest.name}」一次？`, () => contributeQuest(quest.id))));
            if (!quest.claimedAt && !quest.archivedAt && progress >= quest.target) actions.append(button('領取班級收藏蛋', () => guard(`確認「${quest.name}」已完成？領蛋後任務結案，不能撤銷進度。`, () => claimQuest(quest.id)), 'pet-primary'));
            if (!quest.claimedAt && !quest.archivedAt) actions.append(button('結束任務', () => guard('結束任務並保留紀錄？不會發放收藏蛋。', () => archiveQuest(quest.id))));
            card.append(actions);
            const events = el('details'); events.append(el('summary', `查看進度紀錄（${quest.events.length} 筆）`));
            for (const event of [...quest.events].reverse()) {
                const row = el('div', undefined, 'pet-quest-event'); row.append(el('span', `${dateLabel(event.at)} · ${event.amount > 0 ? '+1' : '−1'} · ${event.note}`));
                if (!quest.claimedAt && !quest.archivedAt && event.amount === 1 && !quest.events.some(e => e.reverses === event.id)) row.append(button('撤銷這次進度', () => guard('撤銷這次進度？原紀錄會保留。', () => undoQuestContribution(quest.id,event.id))));
                events.append(row);
            }
            card.append(events); (quest.claimedAt || quest.archivedAt ? history : active).append(card);
        }
        if (!active.children.length) active.append(el('p', '目前沒有進行中的任務。從一個全班都能參與的小目標開始！'));
        panel.append(active, history, el('h3','🥚 班級收藏蛋'));
        const eggs = el('div',undefined,'pet-class-eggs');
        for (const egg of [...(config.collectionEggs || [])].reverse()) {
            const card = el('article',undefined,'pet-quest-card');
            card.append(egg.kind ? interactivePortrait(egg.kind,10) : portrait('cat',9), el('strong',egg.kind ? pets[egg.kind][1] : '神祕班級收藏蛋'), el('p',`來自：${egg.questName}`));
            if (!egg.kind) card.append(button('點我揭曉收藏蛋',() => guard('全班準備好了嗎？揭曉後種類固定保留。',() => hatchCollectionEgg(egg.id)),'pet-primary'));
            else card.append(el('p',`已收錄圖鑑 · ${dateLabel(egg.openedAt)}`));
            eggs.append(card);
        }
        if (!(config.collectionEggs || []).length) eggs.append(el('p','完成任務並領獎後，收藏蛋會出現在這裡。'));
        panel.append(eggs); root.append(panel);
    }
    function setCoinsEnabled(enabled) {
        const config = settings();
        return saveSettings({ ...config, coinsEnabled: enabled,
            ...(enabled && !config.coinsEnabledAt ? { coinsEnabledAt: new Date().toISOString() } : {}),
            rules: config.rules.map(r => ({ ...r, coins: r.coins ?? Math.max(0, r.points) })) },
            { action: enabled ? '啟用金幣' : '暫停金幣累積' });
    }
    // 獎勵規則只設一個分數：加分時成長值、金幣同步增加同樣數量；扣分只扣分數，不影響寵物與金幣。
    function saveRule(values, id = null) {
        const name = String(values.name || '').trim();
        const points = Number(values.points);
        if (!name || name.length > 40 || !Number.isInteger(points) || !points || Math.abs(points) > 1000)
            return Promise.resolve(fail('請填寫規則名稱，分數請填 -1000 到 1000 的非零整數。'));
        const config = settings();
        if (id && !config.rules.some(r => r.id === id)) return Promise.resolve(fail('這項規則已不存在，請重新選取。'));
        const synced = Math.max(0, points);   // 還沒更新的舊版裝置會讀 xp、coins，一併寫成同步值
        const rule = { id: id || uid(), name, points, xp: synced, coins: synced };
        return saveSettings({ ...config, rules: id ? config.rules.map(r => r.id === id ? rule : r) : [...config.rules, rule] },
            { action: id ? '更新獎勵規則' : '新增獎勵規則', reason: name });
    }
    // 發放前與規則編輯時的同步說明：加分帶動成長值與金幣，扣分只扣分數
    function syncText(points, config) {
        if (points < 0) return `每人扣 ${-points} 分；寵物成長與金幣不受影響。`;
        const extra = [config.enabled ? `寵物成長 +${points}` : '', config.coinsEnabled ? `金幣 +${points}` : ''].filter(Boolean);
        return `每人 +${points} 分` + (extra.length ? `，同步${extra.join('、')}。` : '。（寵物成長、金幣尚未啟用）');
    }
    function saveProduct(values, id = null) {
        const name = String(values.name || '').trim(), cost = Number(values.cost);
        if (!name || name.length > 40 || !Number.isSafeInteger(cost) || cost < 1 || cost > 10000) return Promise.resolve(fail('商品名稱限 40 字，價格請填 1～10000 的整數。'));
        const config = settings(), products = config.products || [];
        if (id && !products.some(p => p.id === id)) return Promise.resolve(fail('商品已不存在，請重新整理。'));
        const product = { id: id || uid(), name, cost, active: products.find(p => p.id === id)?.active ?? true };
        return saveSettings({ ...config, products: id ? products.map(p => p.id === id ? product : p) : [...products, product] },
            { action: id ? '更新商店商品' : '新增商店商品', productName: name, cost });
    }
    function addPresetProduct(presetId) {
        const preset = PRODUCT_PRESETS.find(p => p.id === presetId);
        if (!preset) return Promise.resolve(fail('找不到這個預設獎勵。'));
        if ((settings().products || []).some(p => p.name === preset.name)) {
            return Promise.resolve(fail('本班已有同名商品，請到管理商品編輯或重新上架。'));
        }
        return saveProduct({ name: preset.name, cost: preset.cost });
    }
    /** 一次加入多項常用獎勵（只寫入一次）；已有同名獎勵的會略過。 */
    function addPresetProducts(presetIds) {
        const config = settings(), taken = new Set((config.products || []).map(p => p.name));
        const added = PRODUCT_PRESETS.filter(p => presetIds.includes(p.id) && !taken.has(p.name)).map(p => ({ id: uid(), name: p.name, cost: p.cost, active: true }));
        if (!added.length) return Promise.resolve(false);
        return saveSettings({ ...config, products: [...(config.products || []), ...added] }, { action: '加入常用獎勵', count: added.length });
    }
    /** 刪除獎勵。兌換紀錄自己存有當時的名稱與金額，所以不受影響。 */
    function removeProduct(id) {
        const config = settings(), product = (config.products || []).find(p => p.id === id);
        if (!product) return Promise.resolve(false);
        return saveSettings({ ...config, products: config.products.filter(p => p.id !== id) }, { action: '刪除商店商品', productName: product.name });
    }
    function setProductActive(id, active) {
        const config = settings();
        return saveSettings({ ...config, products: (config.products || []).map(p => p.id === id ? { ...p, active: !!active } : p) },
            { action: active ? '商品上架' : '商品下架' });
    }
    let deliveryFilter = 'all', projectionMode = false;
    function deliveryStatus(record) {
        if ((window.pointsHistory || []).some(r => r.petShopType === 'refund' && r.petReverses === record.id)) return 'refunded';
        return record.petDeliveredAt ? 'delivered' : 'pending';
    }
    async function deliver(ids) {
        return change(() => {
            const chosen = new Set(ids);
            const records = window.pointsHistory.filter(r => chosen.has(r.id));
            if (!records.length || records.length !== chosen.size || records.some(r => r.petShopType !== 'redeem' || deliveryStatus(r) !== 'pending')) return fail('選取紀錄已變更或已處理，請重新確認。');
            const at = new Date().toISOString();
            return commit(window.students, window.groups, window.pointsHistory.map(r => chosen.has(r.id) ? {...r, petDeliveredAt: at} : r));
        }, 'shop_deliver');
    }
    function showCoinLedger(studentId) {
        const student = window.students.find(s => String(s.id) === String(studentId)); if (!student) return;
        const dialog = el('dialog', undefined, 'pet-ledger-dialog'); dialog.setAttribute('aria-label', student.name+'的金幣明細');
        const header = el('header', undefined, 'pet-ledger-header');
        header.append(el('h2', student.name + '的金幣明細'), button('關閉', () => dialog.close())); dialog.append(header);
        const content = el('div', undefined, 'pet-ledger-content');
        content.append(el('h3', '目前可用：' + coinsFor(student.id) + ' 金幣'), el('p', '期初餘額：' + (Number(student.petCarryCoins) || 0)), button('前往兌換獎勵', () => {dialog.close(); openStudentShop(student.id);}));
        const seen = new Set();
        const rows = window.pointsHistory.filter(r => {if(String(r.studentId) !== String(student.id) || !r.coinDelta || seen.has(r.id)) return false; seen.add(r.id); return true;});
        let page = 0; const list = el('div'), paging = el('div',undefined,'pet-tools');
        const paint = () => {list.replaceChildren(); paging.replaceChildren();
            for(const r of rows.slice(page*20,(page+1)*20)) {const detail=el('details',undefined,'pet-ledger-record');detail.append(el('summary',(r.coinDelta>0?'+':'')+r.coinDelta+' 金幣 · '+r.reason),el('p',r.timestamp || ''),el('p','原始紀錄：'+r.id));if(r.petReverses) {const original=window.pointsHistory.find(x=>x.id===r.petReverses);detail.append(el('p','對應原始紀錄：'+r.petReverses),el('p',original ? (original.reason+' · '+original.timestamp+' · '+original.coinDelta+' 金幣') : '原始紀錄不在本期帳本，請查看封存備份。'));}list.append(detail);}
            if(!rows.length)list.append(el('p','尚無金幣收支紀錄。'));
            if(page) paging.append(button('上一頁',()=>{page--;paint();}));paging.append(el('span',(page+1)+' / '+Math.max(1,Math.ceil(rows.length/20))));if((page+1)*20<rows.length)paging.append(button('下一頁',()=>{page++;paint();}));};
        paint();content.append(list,paging);dialog.append(content);dialog.addEventListener('close',()=>dialog.remove());document.body.append(dialog);dialog.showModal();
    }
    async function redeem(studentId, productId, expectedCost, requestId = uid()) {
        return change(() => {
            if (window.pointsHistory.some(r => r.petShopRequest === requestId)) return false;
            const student = window.students.find(s => String(s.id) === String(studentId));
            const product = (settings().products || []).find(p => p.id === productId && p.active);
            if (!student || !product) return fail('請選擇目前班級的學生與上架商品。');
            if (!Number.isSafeInteger(product.cost) || product.cost < 1 || product.cost !== expectedCost) return fail('商品價格已變更，請重新確認。');
            if (coinsFor(student.id) < product.cost) return fail('金幣不足，尚未兌換或扣款。');
            const now = new Date();
            const record = { id: uid(), studentId: student.id, studentName: student.name, points: 0, petXp: 0, petEvent: true,
                coinDelta: -product.cost, petShopType: 'redeem', petShopRequest: requestId, productId, productName: product.name, productCost: product.cost,
                reason: '兌換：' + product.name, createdAtMs: now.getTime(), date: now.toLocaleDateString('zh-TW'), timestamp: now.toLocaleString('zh-TW', { hour12: false }) };
            const ok = commit(window.students, window.groups, [record, ...window.pointsHistory]);
            if (ok) notifyPet('redeem', { count: 1, cost: product.cost, productName: product.name, action: '兌換' });
            return ok;
        }, 'shop_redeem');
    }
    async function refund(id) {
        return change(() => {
            const record = window.pointsHistory.find(r => r.id === id && r.petShopType === 'redeem');
            if (!record || window.pointsHistory.some(r => r.petReverses === id)) return fail('這筆兌換不存在或已退幣。');
            if (!window.students.some(s => String(s.id) === String(record.studentId))) return fail('學生已不在本班，請先還原學生名單再退幣。');
            if (!Number.isSafeInteger(record.productCost) || record.productCost < 1 || record.coinDelta !== -record.productCost) return fail('原始兌換金額不符，無法退幣。');
            const now = new Date();
            const reversal = { ...record, id: uid(), coinDelta: record.productCost, petShopType: 'refund', petReverses: id,
                petShopRequest: uid(), reason: '退幣：' + record.productName, createdAtMs: now.getTime(), date: now.toLocaleDateString('zh-TW'), timestamp: now.toLocaleString('zh-TW', { hour12: false }) };
            const ok = commit(window.students, window.groups, [reversal, ...window.pointsHistory]);
            if (ok) notifyPet('refund', { count: 1, cost: record.productCost, productName: record.productName, action: '退幣' });
            return ok;
        }, 'shop_refund');
    }
    function openStudentShop(studentId) {
        shopStudent = String(studentId); shopProduct = ''; shopPage = 0; shopReceipt = ''; shopTab = 'redeem';
        render();
        const shop = document.querySelector('.pet-shop');
        if (!shop) return;
        shop.open = true;
        shop.querySelector('[aria-label="兌換學生"]')?.focus({ preventScroll: true });
        const headerHeight = document.getElementById('app-header')?.offsetHeight || 0;
        window.scrollTo({ top: Math.max(0, shop.getBoundingClientRect().top + window.scrollY - headerHeight - 16),
            behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    }
    /**
     * 兌換商店：三個分頁各做一件事——「兌換獎勵」是上課日常用的，「獎勵設定」集中啟用金幣與管理獎勵，
     * 「兌換紀錄」處理交付與退幣。還沒設定好時自動停在設定分頁，不讓老師在空的兌換畫面找入口。
     */
    function renderShop(root, config) {
        const active = (config.products || []).filter(p => p.active);
        const shop = el('details', undefined, 'pet-shop'); shop.dataset.petKey = 'shop';
        const summary = el('summary');
        summary.append(el('strong', '🛍️ 金幣兌換商店'), el('span', !config.coinsEnabled ? '金幣尚未啟用' : active.length ? `${active.length} 項獎勵上架中` : '尚未設定獎勵', 'pet-shop-state' + (config.coinsEnabled && active.length ? ' is-on' : '')));
        // 第一次畫出來時依設定狀態決定分頁，之後固定下來：老師加完第一項獎勵時不會被突然帶去兌換分頁。
        if (!shopTab) shopTab = config.coinsEnabled && active.length ? 'redeem' : 'setup';
        const tab = shopTab;
        const waiting = window.pointsHistory.filter(r => r.petShopType === 'redeem' && deliveryStatus(r) === 'pending').length;
        const tabs = el('div', undefined, 'pet-shop-tabs'); tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', '商店功能');
        for (const [key, label] of [['redeem', '兌換獎勵'], ['setup', '獎勵設定'], ['history', waiting ? `兌換紀錄・${waiting} 筆待交付` : '兌換紀錄']]) {
            const control = button(label, () => { shopTab = key; productNotice = ''; render(); });
            control.setAttribute('role', 'tab'); control.setAttribute('aria-selected', String(tab === key)); control.dataset.petFocus = 'shop-tab-' + key;
            tabs.append(control);
        }
        const panel = el('div', undefined, 'pet-shop-panel'); panel.setAttribute('role', 'tabpanel');
        if (tab === 'setup') renderShopSetup(panel, config);
        else if (tab === 'history') renderShopHistory(panel);
        else renderShopRedeem(panel, config);
        shop.append(summary, tabs, panel); root.append(shop);
    }
    function renderShopRedeem(panel, config) {
        const active = (config.products || []).filter(p => p.active);
        if (!active.length) {
            const empty = el('div', undefined, 'pet-shop-empty');
            empty.append(el('strong', '還沒有可以兌換的獎勵'), el('p', '到「獎勵設定」挑幾項常用獎勵，或新增自己的獎勵，學生就能用金幣兌換。'),
                button('前往獎勵設定', () => { shopTab = 'setup'; render(); }, 'pet-primary'));
            panel.append(empty);
            return;
        }
        if (!config.coinsEnabled) panel.append(el('p', '金幣目前暫停累積；學生手上的金幣仍可兌換。', 'pet-shop-note'));
        const students = el('select'); students.setAttribute('aria-label', '兌換學生'); students.add(new Option('請選擇學生…', ''));
        window.students.forEach(s => students.add(new Option(`${s.number || ''} ${s.name} · 金幣 ${coinsFor(s.id)}`, String(s.id)))); students.value = shopStudent;
        students.dataset.petFocus = 'shop-student';
        students.addEventListener('change', () => { shopStudent = students.value; shopProduct = ''; shopReceipt = ''; shopPage = 0; render(); });
        const product = active.find(p => p.id === shopProduct);
        const student = window.students.find(s => String(s.id) === shopStudent);
        const balance = student ? coinsFor(student.id) : 0;
        const wallet = el('div', undefined, 'pet-shop-wallet');
        wallet.append(el('span', student ? `${student.name}的可用金幣` : '先選擇要兌換的學生'), el('strong', student ? `🪙 ${balance}` : '🪙 —'));
        const products = el('div', undefined, 'pet-reward-grid'); products.setAttribute('role', 'group'); products.setAttribute('aria-label', '選擇兌換獎勵');
        active.forEach(p => {
            const chosen = shopProduct === p.id;
            const reward = button('', () => { shopProduct = p.id; shopReceipt = ''; render(); }, 'pet-reward-option');
            reward.dataset.petFocus = 'shop-product-' + p.id;
            reward.setAttribute('aria-pressed', String(chosen));
            reward.setAttribute('aria-label', `選擇${p.name}，${p.cost}金幣`);
            reward.append(el('strong', `${chosen ? '✓ ' : ''}${p.name}`), el('span', `🪙 ${p.cost} 金幣`),
                el('small', !student ? '選學生後查看是否足夠' : balance < p.cost ? `還差 ${p.cost - balance} 金幣` : '可兌換', balance >= p.cost && student ? 'pet-reward-affordable' : ''));
            products.append(reward);
        });
        const preview = el('p', !student ? '先選學生，再點選獎勵。' : !product ? `可用金幣 ${balance}，請點選獎勵。` : balance < product.cost ? `可用金幣 ${balance}，還差 ${product.cost - balance} 金幣。` : `可用金幣 ${balance} → 兌換後 ${balance - product.cost}`);
        preview.setAttribute('role', 'status');
        const buy = button(!student ? '請先選學生' : !product ? '請點選獎勵' : balance < product.cost ? `還差 ${product.cost - balance} 金幣` : `兌換「${product.name}」`, async () => {
            if (!student || !product || !await confirmAction(`${student.name} 兌換「${product.name}」？\n扣除 ${product.cost} 金幣，餘額 ${balance - product.cost}。分數與成長值不變。`)) return;
            if (await redeem(student.id, product.id, product.cost)) {
                shopProduct = '';
                shopReceipt = `✓ ${student.name}已兌換「${product.name}」，扣除 ${product.cost} 金幣，剩餘 ${coinsFor(student.id)}。請老師交付獎勵；需要取消可到「兌換紀錄」退幣。`;
                render(); window.NotificationSystem?.success?.('兌換已存本機');
            }
        }, 'pet-primary'); buy.disabled = !student || !product || balance < product.cost || busy;
        const studentLabel = el('label', '① 選擇學生'); studentLabel.append(students);
        const controls = el('div', undefined, 'pet-shop-controls'); controls.append(studentLabel, wallet);
        const catalog = el('div', undefined, 'pet-shop-catalog'); catalog.append(el('h3', '② 點選想兌換的獎勵'), products);
        const checkout = el('div', undefined, 'pet-shop-checkout');
        checkout.append(el('strong', product ? `${student?.name || '尚未選學生'} · ${product.name}` : '③ 確認兌換'), preview, buy);
        controls.append(catalog, checkout);
        if (shopReceipt) { const receipt = el('p', shopReceipt, 'pet-shop-receipt'); receipt.setAttribute('role', 'status'); controls.append(receipt); }
        panel.append(controls);
    }
    /** 獎勵名稱與金幣數的檢查；回傳給老師看的說明，沒有問題時回傳空字串。 */
    function productProblem(name, cost, id = null) {
        if (!name) return '請填寫獎勵名稱。';
        if (name.length > 40) return '獎勵名稱最多 40 個字。';
        if (!Number.isSafeInteger(cost) || cost < 1 || cost > 10000) return '金幣數請填 1～10000 的整數。';
        if ((settings().products || []).some(p => p.id !== id && p.name === name)) return `已經有「${name}」這項獎勵了。`;
        return '';
    }
    function renderShopSetup(panel, config) {
        const products = config.products || [];
        // 1. 金幣開關：和獎勵放在同一處，設定商店不必再到別的區塊找
        const coin = el('div', undefined, 'pet-shop-coin' + (config.coinsEnabled ? ' is-on' : ''));
        const coinText = el('div');
        coinText.append(el('strong', config.coinsEnabled ? '🪙 金幣累積中' : '🪙 金幣尚未啟用'), el('span', config.coinsEnabled ? '正向加分會同時發放金幣，學生可以用來兌換下面的獎勵。' : '啟用後，正向加分會同時發放等量金幣；之前的分數不會換算。'));
        coin.append(coinText, button(config.coinsEnabled ? '暫停累積' : '啟用本班金幣', requestCoinsToggle, config.coinsEnabled ? '' : 'pet-primary'));
        const coinGuide = el('details', undefined, 'pet-shop-guide'); coinGuide.dataset.petKey = 'coins-guide';
        coinGuide.append(el('summary', '金幣怎麼運作？'), chips([['🪙','加 1 分得 1 枚金幣'],['🛡️','扣分、歸零不扣金幣'],['↩️','撤銷獎勵會扣回'],['⏸️','暫停累積後，餘額照樣能兌換']]));
        panel.append(coin, coinGuide);

        // 2. 本班獎勵：直接在清單上改，不必先按「編輯」再到別處填表單
        panel.append(el('h3', `本班獎勵（${products.length} 項）`));
        if (productNotice) { const notice = el('p', productNotice, /^(✓|已)/.test(productNotice) ? 'pet-shop-receipt' : 'pet-shop-warn'); notice.setAttribute('role', 'status'); panel.append(notice); }
        if (products.length) panel.append(el('p', '名稱和金幣數可以直接修改，改完按「儲存」。關掉「上架」學生就暫時換不到，紀錄不受影響。', 'pet-shop-note'));
        const list = el('div', undefined, 'pet-product-list');
        for (const p of products) {
            const draft = productEdits.get(p.id) || { name: p.name, cost: String(p.cost) };
            const row = el('div', undefined, 'pet-product-row' + (p.active ? '' : ' is-off'));
            const name = el('input'); name.value = draft.name; name.maxLength = 40; name.setAttribute('aria-label', `「${p.name}」的名稱`); name.dataset.petFocus = 'product-name-' + p.id;
            const cost = el('input'); cost.type = 'number'; cost.min = 1; cost.max = 10000; cost.step = 1; cost.value = draft.cost; cost.setAttribute('aria-label', `「${p.name}」需要的金幣`); cost.dataset.petFocus = 'product-cost-' + p.id;
            const costLabel = el('label', '🪙', 'pet-product-cost'); costLabel.append(cost);
            const dirty = () => name.value.trim() !== p.name || Number(cost.value) !== p.cost;
            const save = button('儲存', async () => {
                const next = { name: name.value.trim(), cost: Number(cost.value) }, problem = productProblem(next.name, next.cost, p.id);
                if (problem) { productNotice = problem; render(); return; }
                productEdits.delete(p.id);
                if (await saveProduct(next, p.id)) productNotice = `✓ 已儲存「${next.name}」（${next.cost} 金幣）`;
                render();
            }, 'pet-primary pet-product-save');
            const undo = button('還原', () => { productEdits.delete(p.id); productNotice = ''; render(); }, 'pet-product-save');
            // 打字時只切換按鈕顯示，不重畫整個畫面，游標才不會跳掉
            const sync = () => { productEdits.set(p.id, { name: name.value, cost: cost.value }); save.hidden = undo.hidden = !dirty(); };
            for (const field of [name, cost]) {
                field.addEventListener('input', sync);
                field.addEventListener('keydown', event => { if (event.key === 'Enter' && dirty()) { event.preventDefault(); save.click(); } });
            }
            save.hidden = undo.hidden = !dirty();
            const toggle = el('label', undefined, 'pet-switch'), check = el('input');
            check.type = 'checkbox'; check.checked = !!p.active; check.setAttribute('role', 'switch'); check.setAttribute('aria-label', `「${p.name}」上架`); check.dataset.petFocus = 'product-active-' + p.id;
            check.addEventListener('change', () => setProductActive(p.id, check.checked));
            toggle.append(check, el('span', p.active ? '上架中' : '已下架'));
            const remove = button('刪除', async () => {
                if (!await confirmAction(`刪除「${p.name}」？\n這項獎勵會從商店移除；已經兌換的紀錄與金幣不受影響。`)) return;
                productEdits.delete(p.id);
                if (await removeProduct(p.id)) productNotice = `已刪除「${p.name}」`;
                render();
            }, 'pet-product-remove');
            remove.setAttribute('aria-label', `刪除「${p.name}」`);
            row.append(name, costLabel, save, undo, toggle, remove);
            list.append(row);
        }
        // 新增一項：和清單同一種排列，填完按 Enter 或「新增」
        const form = el('form', undefined, 'pet-product-row pet-product-new');
        const newName = el('input'); newName.maxLength = 40; newName.value = productDraft.name; newName.placeholder = '新增獎勵，例如：優先選座位'; newName.setAttribute('aria-label', '新獎勵名稱'); newName.dataset.petFocus = 'product-name';
        newName.addEventListener('input', () => { productDraft.name = newName.value; });
        const newCost = el('input'); newCost.type = 'number'; newCost.min = 1; newCost.max = 10000; newCost.step = 1; newCost.value = productDraft.cost; newCost.setAttribute('aria-label', '新獎勵需要的金幣'); newCost.dataset.petFocus = 'product-cost';
        newCost.addEventListener('input', () => { productDraft.cost = newCost.value; });
        const newCostLabel = el('label', '🪙', 'pet-product-cost'); newCostLabel.append(newCost);
        const add = el('button', '＋ 新增', 'pet-primary'); add.type = 'submit';
        form.append(newName, newCostLabel, add);
        form.addEventListener('submit', async event => {
            event.preventDefault();
            const next = { name: newName.value.trim(), cost: Number(newCost.value) }, problem = productProblem(next.name, next.cost);
            if (problem) { productNotice = problem; render(); return; }
            if (await saveProduct(next)) { productDraft = { name: '', cost: '10' }; productNotice = `✓ 已新增「${next.name}」`; }
            render();
        });
        list.append(form);
        panel.append(list);

        // 3. 常用獎勵：點一下就加入，不必再按「加入本班」後另外去改
        const taken = new Set(products.map(p => p.name)), available = PRODUCT_PRESETS.filter(p => !taken.has(p.name));
        panel.append(el('h3', '從常用獎勵挑選'), el('p', available.length ? '點一下就加入本班，之後可以在上面改名稱或金幣數。' : '常用獎勵都已經加入了。', 'pet-shop-note'));
        const presets = el('div', undefined, 'pet-preset-chips');
        for (const preset of PRODUCT_PRESETS) {
            const added = taken.has(preset.name);
            const chip = button(`${added ? '✓' : preset.icon} ${preset.name}`, async () => {
                if (await addPresetProducts([preset.id])) productNotice = `✓ 已加入「${preset.name}」`;
                render();
            });
            chip.append(el('small', added ? '已加入' : `${preset.cost} 金幣`));
            chip.disabled = added || busy; chip.dataset.petFocus = 'preset-' + preset.id;
            chip.setAttribute('aria-label', added ? `本班已有：${preset.name}` : `加入本班：${preset.name}，${preset.cost} 金幣`);
            presets.append(chip);
        }
        panel.append(presets);
        if (available.length > 1) {
            const all = button(`一次加入其餘 ${available.length} 項`, async () => {
                if (await addPresetProducts(available.map(p => p.id))) productNotice = `✓ 已加入 ${available.length} 項常用獎勵`;
                render();
            });
            all.disabled = busy; panel.append(all);
        }
        const account = window.FirebaseConfig?.getCurrentProfile?.();
        panel.append(el('p', window.FirebaseConfig?.isGoogleUser?.() ? `獎勵與紀錄會隨本班資料同步到 ${account?.email || account?.displayName || '您的 Google 帳號'}。` : '目前先存在這台裝置。登入 Google 帳號後，獎勵與紀錄會隨本班資料同步。', 'pet-shop-sync'));
    }
    function renderShopHistory(panel) {
        panel.append(el('p', '改價或下架不影響歷史成交金額；每筆只能退幣一次。學期封存後請到封存備份查閱舊紀錄。', 'pet-shop-note'));
        const who = el('select'); who.setAttribute('aria-label', '篩選學生'); who.add(new Option('全部學生', ''));
        window.students.forEach(s => who.add(new Option(`${s.number || ''} ${s.name}`, String(s.id)))); who.value = shopStudent; who.dataset.petFocus = 'history-student';
        who.addEventListener('change', () => { shopStudent = who.value; shopProduct = ''; shopPage = 0; render(); });
        const filters = el('div', undefined, 'pet-tools'); filters.append(who);
        for (const [value, label] of [['all', '全部'], ['pending', '待交付'], ['delivered', '已交付'], ['refunded', '已退幣']]) {
            const control = button(label, () => { deliveryFilter = value; shopPage = 0; render(); });
            control.setAttribute('aria-pressed', String(deliveryFilter === value)); control.dataset.petFocus = 'history-filter-' + value; filters.append(control);
        }
        panel.append(filters);
        const history = window.pointsHistory.filter(r => r.petShopType === 'redeem' && (!shopStudent || String(r.studentId) === shopStudent) && (deliveryFilter === 'all' || deliveryStatus(r) === deliveryFilter));
        shopPage = Math.min(shopPage, Math.max(0, Math.ceil(history.length / 20) - 1));
        const selectedDeliveries = new Set();
        const batch = button('交付勾選項目', async () => { const ids = [...selectedDeliveries]; if (ids.length && await confirmAction('確認已交付這 ' + ids.length + ' 筆獎勵？不會再次扣幣。')) { if (await deliver(ids)) { shopReceipt = ''; render(); } } });
        batch.disabled = true;
        if (history.some(r => deliveryStatus(r) === 'pending')) panel.append(batch);
        history.slice(shopPage * 20, (shopPage + 1) * 20).forEach(r => {
            const state = deliveryStatus(r), row = el('div', undefined, 'pet-history');
            row.append(el('strong', `${r.studentName} · ${r.productName}`), el('span', `兌換 -${r.productCost} 金幣`), el('small', r.timestamp));
            row.append(el('span', { pending: '待交付', delivered: '已交付', refunded: '已退幣' }[state], 'pet-delivery-status'));
            if (r.petDeliveredAt) row.append(el('small', '交付時間：' + dateLabel(r.petDeliveredAt)));
            if (state === 'pending') {
                const label = el('label', '選取交付'), check = el('input'); check.type = 'checkbox';
                check.addEventListener('change', () => { check.checked ? selectedDeliveries.add(r.id) : selectedDeliveries.delete(r.id); batch.disabled = !selectedDeliveries.size; batch.textContent = '交付勾選項目（' + selectedDeliveries.size + '）'; });
                label.prepend(check); row.append(label);
            }
            // 已經交付的獎品：退幣後學生會同時有獎品又拿回金幣，要說清楚（v3.74.3）
            const refundAsk = state === 'delivered'
                ? `「${r.productName}」已經交給 ${r.studentName} 了。確定還要退回 ${r.productCost} 金幣嗎？（獎品不會自動收回，請自行確認）`
                : `取消 ${r.studentName} 的「${r.productName}」兌換，退回 ${r.productCost} 金幣？`;
            if (state !== 'refunded') row.append(button('退回金幣', async () => { if (await confirmAction(refundAsk)) { if (await refund(r.id)) { shopReceipt = ''; render(); window.NotificationSystem?.success?.('退幣已存本機'); } } }));
            panel.append(row);
        });
        if (!history.length) panel.append(el('p', '還沒有符合條件的兌換紀錄。', 'pet-shop-note'));
        if (history.length > 20) {
            const paging = el('div', undefined, 'pet-tools');
            if (shopPage > 0) paging.append(button('上一頁兌換', () => { shopPage--; render(); }));
            paging.append(el('span', `第 ${shopPage + 1} / ${Math.ceil(history.length / 20)} 頁`));
            if ((shopPage + 1) * 20 < history.length) paging.append(button('下一頁兌換', () => { shopPage++; render(); }));
            panel.append(paging);
        }
    }
    async function requestCoinsToggle() {
        const config = settings();
        if (!await confirmAction(config.coinsEnabled ? '暫停本班金幣累積？現有金幣與紀錄會保留。' : '啟用後才開始累積金幣，舊分數不換算。\n原本正向加分會發放等量金幣；尚未設定金幣的規則將先使用相同數量，可在規則編輯中調整。')) return;
        await setCoinsEnabled(!config.coinsEnabled);
    }
    function renderPointsBridge() {
        const section = document.getElementById('points-section'); if (!section) return;
        let panel = document.getElementById('points-pet-bridge');
        if (!panel) { panel = el('aside', undefined, 'points-pet-bridge'); panel.id = 'points-pet-bridge'; panel.setAttribute('aria-label', '加分與寵物連動設定'); section.querySelector('h2').after(panel); }
        const config = settings(); panel.replaceChildren();
        panel.append(el('strong', '🐾 加分，也能陪寵物一起成長'));
        const state = el('p', `本班寵物成長：${config.enabled ? '累積中' : '未啟用／已暫停'}　｜　金幣：${config.coinsEnabled ? '累積中' : '未啟用／已暫停'}`); state.setAttribute('role', 'status'); panel.append(state);
        const rewards = [config.enabled ? '寵物成長 ＋3' : '成長未啟用', config.coinsEnabled ? '金幣 ＋3' : '金幣未啟用'];
        panel.append(el('p', `在這裡加 3 分 → ${rewards.join('、')}。一般扣分不扣成長或金幣；啟用前的舊分數不補發。`));
        const actions = el('div', undefined, 'points-pet-actions');
        if (!config.enabled) actions.append(button('啟用本班寵物成長', () => { prepare(); return saveSettings({ ...settings(), enabled: true, enabledAt: config.enabledAt || new Date().toISOString() }); }));
        if (!config.coinsEnabled) actions.append(button('啟用本班金幣', () => { prepare(); return requestCoinsToggle(); }));
        actions.append(button('查看寵物、圖鑑與商店 →', () => { prepare(); render(); window.showSection('pets'); }));
        panel.append(actions);
    }
    function render() {
        renderPointsBridge();
        const root = document.getElementById('pets-section'); if (!root) return;
        const scroll = window.scrollY || 0;
        const opened = [...root.querySelectorAll('details[open][data-pet-key]')].map(d => d.dataset.petKey);
        const focusKey = root.contains(document.activeElement) ? document.activeElement.dataset.petFocus : null;
        renderContent(root);
        opened.forEach(key => { const d = [...root.querySelectorAll('details[data-pet-key]')].find(d => d.dataset.petKey === key); if (d) d.open = true; });
        if (focusKey) [...root.querySelectorAll('[data-pet-focus]')].find(e => e.dataset.petFocus === focusKey)?.focus({ preventScroll: true });
        if (!root.classList.contains('hidden')) window.scrollTo?.({ top: scroll, behavior: 'instant' });
        // 分享快照只在資料與目前班級一致時才交給分享模組比對，是否送出由它判斷。
        if (cid() === expectedClass && memoryMatchesStorage()) window.PetShare?.changed?.();
    }
    function renderContent(root) {
        // render 只負責把目前資料畫出來；切班／重新載入時不要為了整理
        // 圖鑑快取而寫回 petSettings，避免被同步偵測器誤判成老師編輯。
        prepare({ persistCollection: false });
        const config = settings(); root.replaceChildren();
        root.classList.toggle('pet-projection',projectionMode);
        const projection=button(projectionMode?'退出上課投影':'上課投影模式',()=>{projectionMode=!projectionMode;render();},'pet-projection-toggle');projection.setAttribute('aria-pressed',String(projectionMode));root.append(projection);
        const motion = button(reducePetMotion ? '減少動態：開啟' : '減少動態：關閉',()=>{reducePetMotion=!reducePetMotion;try{localStorage.setItem('petReduceMotion',String(reducePetMotion));}catch{} render();});motion.setAttribute('aria-pressed',String(reducePetMotion));root.append(motion);
        root.append(el('h2', '🐾 班級寵物'), el('p', `目前班級：${window.ClassProfiles?.currentProfile()?.name || '預設班級'}`, 'class-context'));
        if (!config.enabled) {
            root.append(chips([['➕','啟用後，加分就會讓寵物長大'],['🛡️','扣分不會退化'],['🆕','從今天開始算，舊分數不換算']]));
            root.append(button('啟用本班寵物成長', () => saveSettings({ ...config, enabled: true, enabledAt: new Date().toISOString() }), 'pet-primary'));
            if (!config.coinsEnabled && !(window.pointsHistory || []).some(r => r.petEvent) && !config.quests?.length && !config.collectionEggs?.length) return;
        }
        // v3.76.1：說明改成圖卡，一眼看懂；細節規則收成短標籤，不再一大段文字。
        const guide = el('details', undefined, 'pet-guide'); guide.dataset.petKey = 'guide';
        const guideSummary=el('summary');guideSummary.append(el('strong','📖 寵物怎麼玩？'),el('span','三張圖卡，30 秒看懂','pet-guide-subtitle'));guide.append(guideSummary);
        const guideBody=el('div',undefined,'pet-guide-body pet-guide-cards');
        const growthGuide=el('section',undefined,'pet-guide-panel');growthGuide.append(el('h3','① 加分，寵物就長大'));
        growthGuide.append(flowCards([['🥚','0','先孵蛋'],['🐣','10','孵化揭曉'],['🌱','50','長大一點'],['🌟','90','成熟'],['👑','150','戴皇冠閃耀']],'pet-guide-path'));
        growthGuide.append(el('p','數字是累積成長值：加 1 分＝長 1 點。','pet-guide-note'));
        const ruleGuide=el('section',undefined,'pet-guide-panel');ruleGuide.append(el('h3','② 放心用的小規則'));
        ruleGuide.append(chips([['🛡️','扣分不會退化'],['🎲',Object.keys(pets).length+' 種隨機孵化，孵出就固定'],['👆','點牠打招呼、拖曳轉一圈，都免費'],['↩️','加錯分可以撤銷']]));
        const syncGuide=el('section',undefined,'pet-guide-panel pet-guide-sync');syncGuide.append(el('h3','③ 換電腦也帶得走'));
        syncGuide.append(flowCards([['🏫','舊電腦','點頭像「存全部班級」'],['🔑','新電腦','登入同一個 Google 帳號'],['🏠','新電腦','點頭像「取回全部班級」']],'pet-guide-sync-steps'));
        guideBody.append(growthGuide,ruleGuide,syncGuide);guide.append(guideBody);
        root.append(guide);
        if (collectionCelebration?.classId === cid()) {
            const notice = el('aside', undefined, 'pet-collection-celebration'); notice.setAttribute('role', 'status');
            notice.append(el('strong', `🎉 全班收集里程碑！已發現 ${collectionCelebration.count} / 30 種`), button('關閉慶祝', () => { collectionCelebration = null; render(); })); root.append(notice);
        }
        root.append(chips([['👆','點一下：打招呼'],['↔️','按住左右拖：轉一圈'],['🔓','Lv.3、Lv.5 解鎖新動作']], 'pet-touch-hint'));
        root.append(button(`全班收集圖鑑 · ${Object.keys(collectionFor()).length} / ${Object.keys(pets).length}`, openCollection, 'pet-collection-entry'));
        window.PetShare?.renderPanel?.(root);
        renderQuests(root);
        renderShop(root, config);
        const views = el('div', undefined, 'pet-view-tools'); views.setAttribute('aria-label', '寵物顯示方式');
        ['compact', 'cards'].forEach(mode => {
            const b = button(mode === 'compact' ? '精簡名單' : '成長卡片', () => { viewMode = mode; try { localStorage.setItem('petViewMode', mode); } catch {} render(); });
            b.setAttribute('aria-pressed', String(viewMode === mode)); b.dataset.petFocus = mode; views.append(b);
        });
        const selectedFilter = button('只看已選', () => { onlySelected = !onlySelected; render(); });
        selectedFilter.setAttribute('aria-pressed', String(onlySelected)); selectedFilter.dataset.petFocus = 'selected-filter'; views.append(selectedFilter); root.append(views);
        const tools = el('div', undefined, 'pet-tools');
        const search = el('input'); search.type = 'search'; search.placeholder = '搜尋姓名或座號'; search.value = query; search.setAttribute('aria-label', '搜尋寵物學生');
        search.dataset.petFocus = 'search';
        search.addEventListener('input', () => { query = search.value; renderCards(); updateCount(); page = 0; renderHistory(); });
        tools.append(search, button('選取目前顯示學生', () => { visibleStudents().forEach(s => selected.add(String(s.id))); render(); }), button('取消選取', () => { selected.clear(); render(); }));
        const groupSelect = el('select'); groupSelect.setAttribute('aria-label', '選取小組'); groupSelect.add(new Option('選取整組…', ''));
        groupSelect.dataset.petFocus = 'group';
        window.groups.forEach((g, i) => groupSelect.add(new Option(g.name, String(i))));
        groupSelect.addEventListener('change', () => { if (groupSelect.value !== '') { window.groups[Number(groupSelect.value)].members.forEach(s => selected.add(String(s.id))); render(); } });
        tools.append(groupSelect); root.append(tools);
        const cards = el('div', undefined, 'pet-cards' + (viewMode === 'compact' ? ' pet-compact' : '')); root.append(cards);
        function visibleStudents() { return window.students.filter(s => `${s.name} ${s.number || s.seatNumber || ''}`.includes(query.trim()) && (!onlySelected || selected.has(String(s.id)))); }
        function renderCards() {
            cards.replaceChildren();
            const list = visibleStudents();
            if (!list.length) {
                cards.append(el('p', onlySelected ? '目前沒有符合的已選學生。可返回全部名單繼續選取。' : '沒有符合的學生，請調整搜尋或先到學生管理新增名單。'));
                if (onlySelected || query) cards.append(button('返回全部名單', () => { onlySelected = false; query = ''; render(); }));
            }
            list.forEach(s => {
                const xp = xpFor(s.id), growth = stage(xp), kind = Object.hasOwn(pets, s.classPet) ? s.classPet : 'cat';
                const card = el('article', undefined, 'pet-card');
                const label = el('label', undefined, 'pet-student'); const check = el('input'); check.type = 'checkbox'; check.checked = selected.has(String(s.id));
                check.dataset.petFocus = 'student-' + s.id;
                check.addEventListener('change', () => { check.checked ? selected.add(String(s.id)) : selected.delete(String(s.id)); if (onlySelected) render(); else updateCount(); });
                label.append(check, el('span', `${s.number || s.seatNumber || ''} ${s.name}`));
                const avatar = el('div', undefined, 'pet-avatar'); avatar.append(interactivePortrait(kind, xp, s.classPetMood || 'normal', { reward: true }));
                card.append(label, avatar, el('strong', `${xp < 10 ? '神祕寵物蛋' : pets[kind][1]} · ${appearance(xp).label}${growth.level ? ' · ' + growth.label : ''}`, 'pet-stage-label'));
                if (growth.level) card.append(el('p', `🏅 ${levelTitle(growth.level)}`, 'pet-level-title'));
                const progress = el('progress'); progress.max = growth.next - growth.start; progress.value = xp - growth.start; progress.setAttribute('aria-label', `${s.name}成長進度`);
                card.append(progress, el('p', `成長值 ${xp} · 距離${growth.level ? '升級' : '孵化'}還有 ${growth.next - xp}`), el('p', nextUnlockHint(xp), 'pet-touch-hint'));
                const exchange = button(`🪙 金幣 ${coinsFor(s.id)} · 明細／兌換 →`, () => showCoinLedger(s.id), 'pet-coin-balance');
                exchange.setAttribute('aria-label', `${s.name}，金幣 ${coinsFor(s.id)}，查看金幣明細與兌換獎勵`);
                card.append(exchange);
                const profile = button(s.petNickname ? `📖 ${s.petNickname} · 成長檔案` : '📖 成長檔案與暱稱', () => openProfile(s.id));
                profile.dataset.petFocus = 'profile-' + s.id; card.append(profile);
                const options = el('details', undefined, 'pet-card-options'); options.dataset.petKey = 'options-' + s.id; options.append(el('summary', '寵物表情'));
                const mood = el('select'); mood.setAttribute('aria-label', `${s.name}的表情樣態`);
                Object.entries(moods).forEach(([key, label]) => mood.add(new Option(label, key))); mood.value = s.classPetMood || 'normal';
                mood.addEventListener('change', () => setPetMood(s.id, mood.value));
                options.append(el('p', '表情樣態（孵化後顯示）'), mood);
                if (xp >= 10) card.append(options); cards.append(card);
            });
        }
        const bar = el('div', undefined, 'pet-award-bar'); const count = el('span'); count.setAttribute('role', 'status');
        const ruleSelect = el('select'); ruleSelect.setAttribute('aria-label', '獎勵規則');
        ruleSelect.dataset.petFocus = 'rule';
        config.rules.forEach(r => ruleSelect.add(new Option(`${r.name} · ${r.points > 0 ? '+' : ''}${r.points} 分`, r.id)));
        if (config.rules.some(r => r.id === selectedRule)) ruleSelect.value = selectedRule;
        ruleSelect.addEventListener('change', () => { selectedRule = ruleSelect.value; });
        const give = button('確認發放', async () => {
            const r = config.rules.find(r => r.id === ruleSelect.value); if (!r) return;
            const ids = [...selected].filter(id => window.students.some(s => String(s.id) === id));
            if (!ids.length) return fail('請先選取學生。');
            if (!await confirmAction(`發放「${r.name}」給 ${ids.length} 位學生？\n${syncText(r.points, config)}`)) return;
            give.disabled = true;
            await award(ids, r.points, r.name);   // 不帶覆寫值：成長值、金幣跟著分數同步
            give.disabled = false;
        }, 'pet-primary');
        give.dataset.petFocus = 'award';
        function updateCount() { bar.classList.toggle('pet-award-active', selected.size > 0); const shown = visibleStudents().filter(s => selected.has(String(s.id))).length; count.textContent = `已選 ${selected.size} 人${selected.size > shown ? `（篩選外 ${selected.size - shown} 人）` : ''}`; give.disabled = !selected.size || busy; }
        bar.append(count, ruleSelect, give); root.append(bar); renderCards(); updateCount();
        const rules = el('details'); rules.dataset.petKey = 'rules'; rules.append(el('summary', '⚙️ 自訂獎勵規則與設定'));
        rules.append(el('p', '每條規則只要設定分數：加分時，寵物成長值與金幣會自動增加同樣的數量；扣分只扣分數，不影響寵物與金幣。規則修改只影響之後的發放。', 'pet-rule-intro'));
        const form = el('form', undefined, 'pet-rule-editor');
        form.append(el('strong', editingRuleId ? '編輯獎勵規則' : '新增獎勵規則'));
        const name = el('input'); name.required = true; name.maxLength = 40; name.placeholder = '規則名稱'; name.setAttribute('aria-label', '規則名稱');
        name.value = ruleDraft.name; name.dataset.petFocus = 'rule-name'; name.addEventListener('input', () => { ruleDraft.name = name.value; });
        function number(label, value, min) { const wrapper = el('label', label); const input = el('input'); input.type = 'number'; input.value = value; input.required = true; input.min = min; input.max = 1000; input.step = 1; wrapper.append(input); return [wrapper, input]; }
        const [pl, point] = number('分數（扣分填負數）', ruleDraft.points, -1000);
        point.dataset.petFocus = 'rule-points';
        const preview = el('p', '', 'pet-rule-preview'); preview.setAttribute('aria-live', 'polite');
        const updatePreview = () => { const n = Number(point.value); preview.textContent = Number.isInteger(n) && n && Math.abs(n) <= 1000 ? syncText(n, config) : '請填寫 -1000 到 1000 的非零整數'; };
        point.addEventListener('input', () => { ruleDraft.points = point.value; updatePreview(); }); updatePreview();
        const submit = el('button', editingRuleId ? '儲存規則' : '新增規則', 'pet-primary'); submit.type = 'submit';
        const actions = el('div', undefined, 'pet-tools'); actions.append(submit);
        if (editingRuleId) actions.append(button('取消編輯', () => { editingRuleId = null; ruleDraft = blankRule(); render(); }));
        form.append(name, pl, preview, actions);
        form.addEventListener('submit', async e => {
            e.preventDefault();
            const ok = await saveRule({ name: name.value, points: point.value }, editingRuleId);
            if (ok) { editingRuleId = null; ruleDraft = blankRule(); render(); if (typeof NotificationSystem !== 'undefined') NotificationSystem.success('規則已存本機'); }
        });
        rules.append(form);
        config.rules.forEach(r => {
            const row = el('div', undefined, 'pet-rule');
            const edit = button('編輯', () => { editingRuleId = r.id; ruleDraft = { name: r.name, points: String(r.points) }; render(); document.querySelector('[data-pet-focus="rule-name"]')?.focus(); });
            edit.setAttribute('aria-label', `編輯「${r.name}」規則`);
            row.append(el('span', `${r.name} · ${r.points > 0 ? '+' : ''}${r.points} 分`), edit, button('移除規則', async () => {
                const ok = await saveSettings({ ...config, rules: config.rules.filter(x => x.id !== r.id) });
                if (ok && editingRuleId === r.id) { editingRuleId = null; ruleDraft = blankRule(); render(); }
            })); rules.append(row);
        });
        if (config.enabled) rules.append(button('暫停成長獎勵（保留寵物與紀錄）', () => saveSettings({ ...config, enabled: false })));
        root.append(rules);
        const history = el('details'); history.dataset.petKey = 'history'; history.append(el('summary', '📒 獎勵紀錄與撤銷'));
        history.append(el('p', '顯示本次搜尋學生的紀錄，每頁 30 筆。撤銷保留原紀錄；已歸零的舊分數不重複扣回。'));
        let page = 0;
        const rows = el('div'); const paging = el('div', undefined, 'pet-tools');
        function renderHistory() {
            const matches = new Set(visibleStudents().map(s => String(s.id)));
            const records = (window.pointsHistory || []).filter(r => r.petEvent && !r.petShopType && matches.has(String(r.studentId)));
            const reversedIds = new Set(window.pointsHistory.filter(r => r.petReverses).map(r => r.petReverses));
            const batches = new Map();
            window.pointsHistory.forEach(r => {
                if (!r.petBatch || r.petReverses || reversedIds.has(r.id)) return;
                if (!batches.has(r.petBatch)) batches.set(r.petBatch, []);
                batches.get(r.petBatch).push(r);
            });
            rows.replaceChildren(); paging.replaceChildren();
            records.slice(page * 30, (page + 1) * 30).forEach(r => {
                const reversed = reversedIds.has(r.id);
                const row = el('div', undefined, 'pet-history'); row.append(el('strong', `${r.studentName} · ${r.reason}`), el('span', `${r.points > 0 ? '+' : ''}${r.points} 分 · 成長 ${r.petXp >= 0 ? '+' : ''}${r.petXp} · 金幣 ${(r.coinDelta || 0) >= 0 ? '+' : ''}${r.coinDelta || 0}`), el('small', r.timestamp));
                if (r.petReverses || reversed) row.append(el('span', r.petReverses ? '撤銷紀錄' : '已撤銷'));
                else {
                    row.append(button('撤銷這筆', async () => { if (await confirmAction(`撤銷 ${r.studentName} 的「${r.reason}」？`)) undo([r.id]); }));
                    const batch = batches.get(r.petBatch) || [];
                    if (batch.length > 1) row.append(button(`撤銷整批 ${batch.length} 人`, async () => { if (await confirmAction(`撤銷這批尚未撤銷的 ${batch.length} 筆獎勵？`)) undo(batch.map(x => x.id)); }));
                }
                rows.append(row);
            });
            if (!records.length) rows.append(el('p', '尚無獎勵紀錄。啟用後試著從原本加扣分頁給予正向加分。'));
            if (page > 0) paging.append(button('上一頁', () => { page--; renderHistory(); }));
            paging.append(el('span', `第 ${page + 1} / ${Math.max(1, Math.ceil(records.length / 30))} 頁`));
            if ((page + 1) * 30 < records.length) paging.append(button('下一頁', () => { page++; renderHistory(); }));
        }
        renderHistory(); history.append(rows, paging); root.append(history);
    }
    function init() {
        remember();
        const menu = document.getElementById('feature-menu-grid') || document.querySelector('button[onclick="showSection(\'grouping\')"]')?.parentElement;
        const nav = button(undefined, () => { window.UsageNotify?.feature?.('pets'); render(); window.showSection('pets'); }, 'bg-gradient-to-br from-amber-50 to-orange-50 p-3 sm:p-4 rounded-xl shadow-md hover:shadow-lg transition-all duration-300 hover:scale-105 border-l-4 border-amber-500 active:scale-95');
        nav.id = 'petsNavBtn';
        nav.append(el('div', '🐾', 'text-2xl sm:text-3xl mb-1 sm:mb-2'), el('div', '班級寵物', 'font-semibold text-gray-700 text-sm sm:text-base'));
        menu?.append(nav);
        const section = el('section', undefined, 'section hidden'); section.id = 'pets-section'; document.getElementById('grouping-section')?.after(section);
        const entry = button('🐾 寵物成長／批次獎勵', () => { window.UsageNotify?.feature?.('pets'); render(); window.showSection('pets'); }, 'pet-nav'); document.getElementById('pointsHistory')?.before(entry);
        // 同頁正常操作也會改動共用資料；獎勵操作開始時仍檢查其他分頁造成的衝突。
        document.addEventListener('click', e => {
            // 班級選單、導航等頁面操作只需要刷新防覆蓋快照，
            // 不應因為點一下畫面就把圖鑑快取寫回並製造同步異動。
            if (!busy && !e.target.closest('#pets-section') && !e.target.closest('#points-section')) {
                prepare({ persistCollection: false });
            }
        });
        window.addEventListener('storage', () => { /* 保留快照，下一次操作會阻擋過期分頁。 */ });
        // 登入狀態比畫面晚確定（重新整理時常見）：登入或登出後重畫，商店底部的「存在這台裝置／同步到帳號」說明才會正確（v3.74.3）
        (function watchAuth(attempt) {
            const config = window.FirebaseConfig;
            if (!config?.onAuthStateChanged || !config.getDb?.()) { if (attempt < 60) setTimeout(() => watchAuth(attempt + 1), 500); return; }
            try { config.onAuthStateChanged(() => { if (!busy && !document.getElementById('pets-section')?.classList.contains('hidden')) render(); }); } catch (e) { /* ignore */ }
        })(0);
        render();
        if (location.hash === '#pets') window.showSection('pets');
    }
    window.ClassPets = { deliver, deliveryStatus, nextUnlockHint, interactionFor, createQuest, contributeQuest, undoQuestContribution, claimQuest, archiveQuest, hatchCollectionEgg, questProgress, profileFor, renamePet, collectionProgress, award, undo, xpFor, coinsFor, setCoinsEnabled, saveRule, saveProduct, addPresetProduct, addPresetProducts, removeProduct, setProductActive, redeem, refund, setPetMood, assetName, stage, appearance, milestone, render, prepare, settings, collectionFor, collectionStagesFor,
        pets, moods, eggStage, portrait, interactivePortrait, rewardFor, levelTitle, levelUnlocks, matchesStorage: memoryMatchesStorage };
    // 學生分享頁（pets.html）只借用寵物圖像與互動，不建立老師端的選單與管理畫面。
    if (document.documentElement?.hasAttribute?.('data-pet-viewer')) return;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
