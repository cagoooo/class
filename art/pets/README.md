# 班級寵物 3D 素材

本組素材為專案原創程序建模，使用 Blender 5.2.1 LTS、Blender MCP（protocol 5）及 EEVEE 渲染。未下載外部模型或貼圖。

- 30 種：小貓、小狗、小兔、熊貓、狐狸、小熊、企鵝、貓頭鷹、烏龜、小龍、水豚、六角恐龍、獅子、老虎、大象、長頸鹿、斑馬、猴子、無尾熊、小熊貓、浣熊、水獺、刺蝟、松鼠、綿羊、小豬、青蛙、海豹、小鹿、獨角獸。
- 每種幼年、成長、成熟各有 5 種表情／姿態（normal、happy、sleepy、wave、curious），共 450 張；另有 4 張共用蛋（0–2 安靜孵育、3–5 出現裂紋、6–8 裂縫擴大、9 即將破殼）。10 成長值才揭曉種類，不提前透露。舊版 13 張蛋資產保留相容。
- `build-pets.py`：基礎建模；`refine-pets.py`：v3.40.0 材質、五官、配件與互動姿態精修，渲染工具自動合併兩者。
- `evolve-pets.py`：v3.41.0 三階段頭身比例與物種輪廓；由渲染工具一起載入，在歪頭姿態前套用，臉部與五官同步變形。
- `color-pets.py`：30 種各自的身體、腹部、腳掌與附肢分區配色；保留細緻表面顆粒，所有階段與姿態一致套用。
- `source/*.blend`：各種類成熟造型與四段蛋的可編輯 Blender 場景。
- `pet-lineup.jpg`：30 種造型總覽；`egg-progress.jpg` 為四段蛋造型。
- 網站載入 `assets/pets/rendered/*.webp`，寵物 480×540、蛋 320×360 透明背景，延遲載入。造型總覽僅供製作檢查，未放入未解鎖的遊戲圖鑑。

網站使用 **3D 預先渲染圖片**，不是 WebGL 即時旋轉模型。種類於首次達到 10 成長值時以瀏覽器加密亂數等機率抽出；前端不提供完整圖鑑，孵化前不展示種類，不能手動挑選或重抽。抽出後固定保存。表情由老師選擇，孵化升級回饋使用開心樣態；不另加經濟或成長規則。

## 重製

1. 在獨立的 Blender 程序執行 `scripts/start-pets-blender-mcp.py`。確認 addon 實際監聽埠；舊設定為 18765，本次 addon 自動啟動於 9876，未修改全域 MCP 設定。
2. 在已安裝 Python MCP SDK 的環境執行 `scripts/render-pets-mcp.py --server <已安裝的 blender-mcp 可執行檔> --port <實際埠> --batch --refined --prompt <使用者原始要求>`。安全模式保持開啟，遙測保持停用。渲染只清理專用 `ClassPetsStudio` 場景；移除 `--refined` 可重製舊基礎造型與蛋。
3. 執行 `scripts/pack-pet-renders.py`（需要 Pillow），將原始 PNG 打包為 WebP。
4. 執行 `node scripts/test-class-pets.cjs`，驗證 30 種隨機抽選、蛋進度門檻、表情、路徑白名單與既有金幣帳本。

商品、金幣、成長資料不在 Blender 場景中。`students.classPet`、`students.classPetRevealed` 與 `students.classPetMood` 隨既有班級同步與備份儲存。

增量渲染可用 `--kinds monkey,mystery --force` 指定重製；打包只更新有異動的 PNG。

可加 `--moods curious` 僅重製指定姿態。打包後執行 `scripts/verify-pet-evolution.py`，檢查全套尺寸、透明邊界，以及 30 種每階段至少 12% 的輪廓高度差；另需人工檢視進化比較圖，數值檢查不能取代造型判斷。

加 `--grouped` 可將同一物種的渲染合併為一次 MCP 呼叫，逐物種回報完成；仍逐圖建立模型、渲染與驗證輸出，MCP 安全模式保持開啟。

2026-09-22：共用蛋改為較大的繽紛漸層蛋殼。Blender MCP 製作四段靜態 3D 渲染，前端以輕微縮放／旋轉呈現呼吸晃動；遵守 reduced-motion。

2026-09-27：450 張精修寵物圖搭配前端 9 類點按動態；每種 3 句專屬台詞，另有共用短句。互動姿態暫時顯示後回復原表情，不修改儲存的 mood、成長或金幣，只按需載入已解鎖階段。不是即時 3D 骨架動畫。

v3.41.0：幼年縮短身體與附肢，成長期拉長身形，成熟期拓展大型尾羽／翼／角／鬃毛等輪廓；三階段保持相同鏡頭。Lv.1～2 基本互動，Lv.3 解鎖 wave，Lv.5 解鎖 curious；基本 normal／happy／sleepy 保留。全部姿態素材仍製作以利後續維護，但前端不載入未達門檻的互動姿態。

v3.65.0（2026-11-18）：孵化提示加入破殼短動畫，沿用既有 `mystery-egg-hatching` 蛋圖以 CSS clip-path 切成上下兩半飛開，再彈出該寵物 happy 圖；未新增 Blender 素材（評估過 Blender 5.3，新功能與預先渲染圖片流程無關，維持 5.2.1 LTS）。

v3.70.0（2026-11-22）：老師反映成熟期「太壯、像肌肉、很醜」。根因是 `evolve-pets.py` 成熟期身體寬 1.32、高 1.62，頭反而縮成 0.94（小頭大身體），另加了肩膀／臀部圓球、大腿圓球與左右兩條大尾巴。
- 改成 Q 版長大：頭跟著變大（0.96 → 1.04 → 1.12），身體適度變大（寬 0.76 → 0.92 → 1.02、高 0.74 → 1.04 → 1.26），脖子重疊維持約 0.28。
- 移除肩膀／臀部、大腿圓球與兩側大尾巴；獅子鬃毛縮小、只留獅子；翅膀與鰭變小；角、鹿角、刺、殼脊保留；附肢放大倍率 1.28 → 1.16。
- 三階段輪廓高度仍各成長 14% 以上（驗證門檻 12%）。
- 全部 450 張改用 **Blender 5.3.0** 重新渲染（OpenGL 啟動：`--gpu-backend opengl`，Vulkan 會在 Intel 顯示卡閃退）。`render-pets-mcp.py` 在建模前關閉 `use_translate_new_dataname`，系統中文時新材質節點仍叫 `Principled BSDF`，不會整隻變灰。新增 `--stages` 篩選。
- 網站圖片網址版本改由 `js/class-pets.js` 的 `PET_ART_REV` 控制；寵物圖在不隨版本清掉的圖片快取裡，**重新渲染後一定要改這個值**。蛋沒有重製，維持 `?v=3.36.0`。

v3.71.0（2026-11-22）：新增第四階段「閃耀」（`glory`，Lv.8／成長值 150 起），老師選擇「閃耀榮耀型」。
- 身形、配色、勳章與成熟期完全相同（`refine-pets.py` 以 grown 建模，`evolve_pet` 收到 glory 才加配件），不再長大。
- 新增：頭頂金色皇冠（5 尖角＋頂端小珠＋正面粉紅寶石，建在原始頭頂座標，跟著頭一起放大、歪頭時一起轉）、底座金環、身旁 4 顆十字星光。
- 30 種 × 5 表情 = 150 張，檔名 `{種類}-glory-{表情}.webp`，全套共 600 張。`verify-pet-evolution.py` 檢查閃耀期輪廓比成熟期高 2%～12%（只多皇冠、沒有變大）。
- 前端：`appearance()` Lv.8 起回傳 glory、圖鑑多一格「閃耀・Lv.8」、Lv.8 升級提示「閃耀造型」、成長指南多一步、分享頁依 maxLevel ≥ 8 顯示閃耀造型；`PET_ART_REV` 改 3.71.0。

v3.76.0（2026-12-03）：新增「左右轉動」素材。`scripts/render-pet-turntable.py` 在 Blender 背景模式（`blender --factory-startup --background --gpu-backend opengl --python ...`）直接建模，鏡頭燈光不動、寵物整隻繞垂直軸轉，30 種 × 4 階段各 12 角度（normal 表情，第 0 格等於原本正面圖），輸出到 `art/pets/turntable/`（不進版控）；`scripts/pack-pet-turntable.py` 每格縮成 360×405、合成 4320×405 長條圖到 `assets/pets/turntable/`。每階段約 15 秒、全套約 30 分鐘。改了建模或配色後要一起重渲，並改 `js/class-pets.js` 的 `PET_TURN_REV`。

v3.76.1（2026-12-04）：轉動改成一圈 24 格（每格 15 度）讓拖曳更平滑。原本 12 格改編號為偶數格（i → 2i），`render-pet-turntable.py` 只補拍缺的格（已存在就跳過），預設 `--frames 24`；長條圖 8640×405，全套約 25 MB（單張約 210 KB，只在拖曳時下載）。
