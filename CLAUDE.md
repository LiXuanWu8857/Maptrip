# Maptrip — 專案交接文件

**目前版本：v1.1.509**（2027-01-01）。使用者是台灣的計程車司機（繁體中文、台灣用語，例如「動態島」不是「靈動島」、「螢幕鎖定」不是「鎖屏」）。溝通原則：「科學一點」——先重現、量測、用測試驗證，不要用猜的。
注意：這支專案可能有多個 session 並行開發，push 前務必 `git fetch` 並 fast-forward/rebase 到最新（v245 找客熱區、v246 GPS 飄移群清理、v253 找客熱區崩潰修復、v254 每小時收入都由不同 session 加入）。**詳細並行開發規則見文末「慣例」。**

## 架構

- **Capacitor 6 hybrid App**：iOS 原生殼（WKWebView）遠端載入 GitHub Pages 網頁
  `https://lixuanwu8857.github.io/Maptrip/`。改網頁 code 不用重新打包 App。
  - **v1.1.509 UI 動畫 6 項（使用者看 FB「10 High Craft Transitions」影片挑的）**：新模組 `js/ui-motion.js`（MaptripMotion，自帶 CSS）。
    ① 長按確認：`#arrive-btn`（已抵達＝結束行程）、取消預約視窗的「確定取消」`.bk-cx-ok`（使用者 1/1 指定放這裡，卡片「✕ 取消」維持一般點擊）要按住 0.5 秒（使用者從 1 秒改成 0.5 秒，`HOLD_MS`）（底色填滿＋小圈圈），capture 階段擋掉沒按滿的 click，
    按滿才 `el.click()` 走原本 onclick；手指移動 >12px（在捲動）取消；短按跳 toast 提示。動態島/URL 結束不受影響。
    ② 按鈕變進度條：`MaptripMotion.progress(btn)`；同步面板「⬇️ 匯出備份」、`cloud-outbox panelHtml` 的「☁️ 立即上傳」（原「立即重試」連結改按鈕，`data-mt-progress="upload"`，看 `MaptripOutbox.info().days` 剩幾天）。
    ③ 骨架畫面：`MaptripMotion.handoff(el, fn, kind)`——`showHistory` 改成先顯示面板＋骨架（kind='history'＝沿用歷史清單排版：月份卡＋每日列同 class、字換灰條）、下一幀才 `renderHistorySheet`；`finance.open` 同理（只有打開那次，切期間不變）。
    ④ 開關壓扁回彈：autonav 設定 `.mt-an .sw`（點了整個重畫 → document 冒泡階段同一事件內找同 data-master/data-app 的新按鈕掛 keyframes，只動 transform；用 setTimeout 會先畫一幀終點＝卡）。
    ⑤ 膠囊滑動：收支報表 `.fin-pseg`、`.fin-tabs` 插 `.mt-pill`，MutationObserver 看 class 變化移動。
    ⑥ 選單從按鈕長出來：`#top-menu` display 變 block 時從 ☰ 位置用 clip-path 展開（不改 getBoundingClientRect，`_menuHitBtn` 座標判斷不受影響）。`mt-grow` 關選單才拿掉——開著拿掉會重播原本的 menuFadeIn＝閃一下。收回動畫：closeTopMenu 直接 display:none，所以在原位放一份不能點的複本（根節點留 id＝沿用樣式、子節點 id 拿掉）用 clip-path 縮回 ☰，0.18 秒後移除；真的選單狀態不動。
    全部尊重 prefers-reduced-motion。預覽頁在分支 claude/ui-motion-preview（preview/ui-motion-preview.html）。
  - **v1.1.508 預約可取消＋取消原因（使用者要求，原因非必填）**：預約卡片次要列加「✕ 取消」（跟直接完成一樣，跑這筆中隱藏）→
    新模組 `js/booking-cancel.js`（MaptripBookingCancel）底部彈窗：顯示時間/客人/上車點、快速原因（客人臨時取消/改期/聯絡不上/已改派他人）＋自由輸入（最多 200 字）。
    `MaptripBooking.cancel(id, reason)`：status=cancelled、cancelledAt、cancelReason（一律寫字串，空也寫 ''，因雲端 merge 寫入刪欄位清不掉舊值），走 `save()`＝本機＋帳號備份＋雲端。
    清單：已取消不再混在日期分組，改在「✕ 已取消（N）」區（新到舊、顯示原因或「未填原因」、↩ 還原＝`reopen`），排在「已完成」上面。已完成的不能取消。
    測試 `tests/booking/cancel.test.js`（29 項，免模擬器）。
  - **v1.1.507 不再開 Firestore 離線快取＋支出寫入/刪除也走 REST（12/26 23:44 新增支出又跳 INTERNAL ASSERTION）**：
    拿掉了 v1.1.503 的重開連線後 SDK 還是壞第二次 → 懷疑 SDK 自己的 IndexedDB 離線快取（WebView 儲存被清/換過後）壞掉。
    `sync.js init` 不再 `enablePersistence`（`window.__MT_FS_PERSIST` 才開）；離線重送改由 outbox＋保險箱負責；首個 days 快照若是空的快取快照就略過（等伺服器）。
    `writeExpense/deleteExpense` 走 `_withRest`（SDK 15–20 秒/內部錯誤 → `MaptripRest.patchDoc`（updateMask＝merge）/`deleteDoc`）。測試 sync-e2e ⑫⑬。
  - **v1.1.506 地圖精簡開關收進設定（使用者要求）**：地圖上的 `#declutter-toggle` 浮動鈕拿掉，改成「☰ → ⚙️ 設定」裡的 `#declutter-menu-btn`「🧹 地圖精簡：開／關」
    （`data-menu="declutter"` → `_dispatchMenu` 關選單＋`MaptripDeclutter.toggle()`，toast 提示；標準地圖時藏起來）。預設精簡、記憶 `maptrip_declutter` 不變。測試 declutter 28 項。
  - **v1.1.505 地圖拿掉停車場藍 P（12/27 使用者嫌地圖太亂）**：`js/transit.js` 移除 mt-parking 圖層與圖示，捷運/火車/機場/加油站照舊；
    選單「停車場」搜尋（nearby.js）不受影響。標準地圖（Google 圖磚）的停車場不動。測試 `tests/map/transit-no-parking.test.js`（12 項，舊版 5 項失敗）。
    同版加「🧹 精簡／🗺 完整」切換鈕（使用者選的方案 4，單行道鈕右邊、只在向量地圖顯示，預設精簡，記 `maptrip_declutter`）：新模組 `js/map-declutter.js`（MaptripDeclutter），
    gl-compat 兩個就緒路徑在 Transit 後 `install(gl)`。精簡＝捷運/火車圖示不重疊、站名 z16.3/加油站名 z16.8、盾牌只留 motorway/trunk/primary 且間距 600、
    highway-name-minor/label_other z16.6、highway-name-path z17.5；完整＝還原原值。預覽頁在分支 claude/map-preview（preview/map-preview.html）。測試 `tests/map/declutter.test.js`（27 項）。
  - **v1.1.503 Firestore SDK 壞掉時的備用上傳（12/26 21:29 血淚）**：SDK 出現「INTERNAL ASSERTION FAILED: Unexpected state」後
    所有讀寫都失敗（不重開不會好），當天 11 趟上不去（都在保險箱）。新模組 `js/firestore-rest.js`（MaptripRest）用 Firestore REST API
    ＋登入權杖：GET→聯集→PATCH（帶 updateTime/exists=false 前提，被搶先改就重讀，等同交易），規則照樣把關。`sync.js uploadDay`：
    SDK 失敗（內部錯誤/unavailable/20 秒沒回應）→ 同一次改走 REST；看到 INTERNAL ASSERTION 後本次開 App 都走 REST，面板顯示「雲端連線元件故障」。
    **移除 outbox 卡住時的 disableNetwork/enableNetwork**（疑似觸發該 assertion），改成切 REST＋換權杖。outbox 逾時 45→90 秒。
    **支出（12/26 22:47 App 支出全空，雲端其實都在）**：支出以雲端為主、localStorage 快取，只在打開收支報表時才綁監聽；WebView 被清空＋SDK 壞掉＝看不到。
    保險箱加 `expenses.json`（noteExpenses/markExpenseDeleted，只增不減），開機快取空就補回並排進待上傳；finance `bindExpenseSync` SDK 壞掉或監聽 8 秒沒資料
    → `MaptripSync.readExpensesRest`（REST 列集合）。測試 vault ⑩、sync-e2e ⑪。
    測試 sync-e2e ⑦–⑩（舊版 ⑦ 失敗）。
  - **v1.1.502 上傳待辦無限重傳修正（v1.1.501 上線當晚）**：面板「還有 0 趟沒上傳」列 28 個舊日期且一直重試。根因＝
    `mergeCloudIntoLocal` 用 `JSON.stringify` 比本機與雲端：Firestore 讀回的欄位順序不同、單日太大的日子雲端存的是壓縮版
    → 永遠「不一樣」→ 回推 → 寫入觸發快照 → 又回推（v1.1.501 前的 syncDay 也有同樣的重複寫入，只是看不到）。
    修法 `sync.js _canon`（鍵排序後比）＋`_sameAsCloud`（拿 `_fitForCloud` 後的版本比）、`uploadDay` 內容一樣就不寫；
    `cloud-outbox.js` 剛上傳成功 30 秒內的 merge 重排且雲端都有＝忽略；0 趟時面板不再列紅字。測試 sync-e2e ⑥（舊版 2 項失敗）。
  - **v1.1.501 行程不再遺失（12/26 第三次掉行程：重開機後 WebView 儲存整個空了＋當天沒上雲）**：
    ① `js/trip-vault.js`（MaptripVault）行程保險箱＝每次 TripStore 落盤也寫 `Documents/Maptrip備份/vault/u_<uid>/days/<日>.json`
    （只增不減、刪除只記 deleted.json、.tmp 改名），開機（startApp，boot 前最多等 4 秒）本機缺的趟自動補回；owner.json 補回 data_uid；
    讀不到＝locked 每 15 秒重試；active.json 接回記錄中；黑盒子抄到 vault/log.txt。② `js/cloud-outbox.js`（MaptripOutbox）上傳待辦：
    `sync.js uploadDay` 改交易「讀→聯集→寫」、確認才算，失敗退避重試、卡住重開連線＋換權杖，頂列 `#upload-badge`「未上傳／未登入／登入失效 N 趟」，
    首個伺服器快照後 `_reconcile`。③ file-backup.js：保險箱確認前不寫、本機 <80% 保險箱不寫、latest 聯集、當天 full 小 10% 不蓋。
    ④ 原生：SceneDelegate 未解鎖不載網頁、MapTripOTA state.json 讀不到不覆寫（要 Mac Run）。詳見 `docs/行程不再遺失-v1.1.501.md`；
    測試 `tests/vault/`（保險箱 35、待辦 17、同步端到端 16，免模擬器；browser.test.js 需 chromium）。
  - **v1.1.500 行程完成頁「↩ 繼續行程」（12/25 誤按結束）**：車資對話框標題列右側按鈕（`#fare-resume`，只在剛結束的
    完成頁顯示，編輯舊趟/存好車資後隱藏）。`recorder.resumeTrip(trip)`：endTrip 已落盤＋上雲的那趟整趟撤回
    （地圖線、今日清單、`removeTripFromStorage(id,{noTrash:true})`＝本機＋雲端＋墓碑、不進回收桶），再以**新 id**、
    原 startTime、原始 coords 接回記錄中（舊 id 已立墓碑，沿用會被濾掉＝掉行程）。動態島 startTrip 後立刻 updateTrip
    補真正時間/里程；預約 `noteTripEnd/undoTripEnd`（被標完成的那筆還原、正在跑哪一筆還原）；導航 `onTripResumed`
    取消「存好車資就結束導航」。結束到按繼續之間沒收 GPS，下一點直線接上。Android 浮窗數字鍵盤那條路不支援。
    測試 `tests/resume/resume-trip.test.js`（30 項，免模擬器）。
  - **v1.1.499 換帳號後沒抓回本機的保險＋空備份不擠掉好備份（12/20 血淚）**：12/20 晚 Gmail↔記帳切 4 次，22:50 切回後本機 0 MB、
    歷史空白（雲端 109 天都在，手動「清除本機並重抓雲端」才回來）。模擬器實測正常流程切 6 次都抓得回，缺口是 **days 監聽出錯/沒送資料時
    永久停止、沒補救**，且面板「雲端 N 天」從不重置（顯示上一個身分的舊數字，看不出監聽斷了）。修法 `sync.js`：`_onDaysErr` 退避重試
    （2s→2min 共 6 次）、`healFromCloud` 登入/重抓後 15 秒、回到前景、首快照後本機仍空時自檢——`_needHealRead` 判斷要不要讀、
    `_missingDays` 找本機缺的活趟（墓碑不算）、只寫本機 `mergeCloudIntoLocal(...,{noPush:true})` 不回推；onAuth 重置 cloudInfo/錯誤，
    面板顯示「讀取中…／⚠ 讀取失敗（code），自動重試中」。`file-backup.js`：本機 0 趟一律不寫（latest/full/preswitch），
    `_pruneList` 收 readdir `{name,size}`，最大那份 full 永不刪。Info.plist 兩個 key 的終端機步驟 `docs/檔案App看得到備份-Info.plist.md`。
    測試 `tests/sync/`（switch-refill 18 項需模擬器、舊版 3 項失敗；file-backup 13 項免模擬器）。
  - **v1.1.498 資安修補（12/11 資安檢查 8 項）**：`firestore.rules` 大改——invites 不可列舉、兌換只能動 claimedBy/claimedName（未過期/未撤銷）、
    加入車隊 members 要帶 `code` 由規則回查 groupInvites、groups 只准 memberCount ±1（ownerUid 鎖死）、groupInvites 不可列舉/不可改、
    熱點格子（hotspotGrid 與 groups/*/grid）欄位/cellId/台灣範圍/單次 ≤+500、commissions/manualTrips/expenses 型別檢查。
    新模組 `js/safe-data.js`（MaptripSafe）在雲端資料入口消毒（防記帳者↔司機儲存型 XSS；applyCommission 不再把字串寫進 days）。
    新註冊自動寄 Email 驗證信（不強制）。index.html 保守 CSP（object-src/base-uri）。TDX Worker 加固版 `worker/maptrip-tdx.js`。
    **上線順序：先推 gh-pages 等手機 OTA，再發佈規則**（舊版 App 加入車隊不帶 code 會被新規則擋）。
    後台步驟 `docs/資安修補-v1.1.498-後台設定步驟.md`；測試 `tests/security/`（規則 62 項、消毒 12 項）。
  - **v1.1.497**：離線開機的標準地圖，連網後在閒置時（無行程/回放/對話框、30 秒沒碰、前景、樣式抓得到）自動重載切回向量（`_offlineGlRestore`）。
  - **v1.1.496**：沒網路開機改走標準地圖（向量樣式在網路上，離線載不到）；向量引擎斷網失敗不再判定壞掉重載，恢復網路自動重抓樣式。
  - **v1.1.495 起 iOS 改「機身副本＋背景自我更新」（離線冷開 Phase 2，需新外殼）**：`native/MainViewController.swift`
    覆寫 `instanceDescriptor()`→ `serverURL=nil`，從 App 內 `public/`（`npm run build` 產 `app-www/`）或
    `Library/NoCloud/maptrip-ota/<v版本-commit>/` 載入，**origin 固定 `capacitor://localhost`**（資料一條龍、沒網路也開）。
    `js/ota.js` 有網路時比 gh-pages `version.json`，較新 → GitHub API 取該 commit 檔案清單、raw 下載變動檔（驗 git blob SHA-1）
    → `state.json` pending → **下次完全關閉 App 再開**換上；開機 20 秒寫 healthy，原生見新版連 3 次沒 healthy 自動退回。
    **gh-pages 每一版都必須包含 `js/ota.js` 並在 index.html 載入**（ota.js 會拒收缺更新器的版本）。檔案清單規則
    `scripts/build-app-www.js` 與 `js/ota.js _include` 要一致。Android 不變（仍遠端載入 server.url）。
    同步面板可切回「從網路載入」（state.json mode=remote；換 origin＝本機資料互不相通）。
  - **v1.1.494 檔案備份**：`js/file-backup.js` 用 `@capacitor/filesystem` 寫 Documents/`Maptrip備份/`（同匯出格式），
    Info.plist 需 `UIFileSharingEnabled`、`LSSupportsOpeningDocumentsInPlace`。
- **iOS 簽署**：免費開發者帳號，7 天憑證，每週日晚上 8 點有自動提醒（Routine）
  要接電腦用 Xcode 重新 Run。原生檔案在 `native/`（使用者的 Xcode 專案裡是複本，
  改了 `native/*.swift` 要提醒使用者換進 Xcode）。
- **雙地圖引擎**：
  - 標準＝Leaflet 1.9.4 + leaflet-rotate（Google 圖磚，`keepBuffer:0`）
  - 向量（Beta）＝MapLibre GL 4.7.1，經 `js/gl-compat.js` Leaflet 相容層，app.js 不分引擎
  - 引擎選擇（index.html loader）：**App 內預設向量**（`maptrip_gl='0'` 才關）、
    **瀏覽器（Safari 後備）預設標準**（`'1'` 才開，Safari 分頁記憶體上限低，向量會崩）
  - `mt_glfail`（時間戳）＝GL 失敗後 3 小時走標準；`mt_glfail_reason`
    ∈ {crashloop, reloadloop, loadfail, jsfail}，開機時 toast 告知使用者
- **儲存**：`js/store.js` TripStore（IndexedDB，記憶體快取＋同步門面 loadTrips/saveTrips、
  逐日髒檢查非同步落盤、開機聯集合併自 localStorage 備份、墓碑過濾）
- **雲端**：`js/sync.js` Firebase Auth + Firestore。`users/{uid}/days`（行程）、
  `commissions/{tripId}`（抽成，記帳者可寫）、`meta/access.bookkeepers`、`invites/{code}`
  - **帳號隔離（v265，血淚）**：本機（IndexedDB `maptrip_v1`）**不照帳號分開**。原本換帳號登入只
    「合併」雲端進本機、從不清 → ① 顯示到上一個帳號行程 ② 首快照把上一個帳號「本機獨有日子」
    **回推進新帳號雲端（跨帳號污染！）**。修法：`maptrip_data_uid` 記「本機資料屬於誰」；
    `_switchDecision(prev,uid)`＝換帳號才清（`TripStore.clearAll` 清記憶體＋IndexedDB＋localStorage
    備份＋墓碑），且**只有延續同帳號 `_pushLocalOK` 才回推本機獨有日子**（杜絕污染）。
    手動修復鈕 `MaptripSync.resetLocal`（同步面板「🧹 清除本機並重抓雲端」）。自檢 9 項全過。
    **注意：既有裝置 data_uid 未設 → 首次登入不自動清（保護離線 backlog），需手動按修復鈕一次**
  - **單日太大上傳失敗＝整天靜默掉資料（v1.1.493，血淚）**：使用者回報某天（12/13）行程不見。根因＝該天資料
    超過 **Firestore 單筆文件 1MiB 上限**（多半是「沒貼到路的原始 GPS 軌跡」撐爆），`syncDay` 的 `ref.set` 直接失敗，
    雖有 `⚠ 雲端備份失敗` toast 但**整天就是沒上去**，哪天手機一掉就永久沒了（舊 App 刪掉＝本機也沒、沒 iCloud 備份＝救不回）。
    修法 `sync.js _fitForCloud(trips)`：上傳前 `_docBytes` 量大小，超過 `CLOUD_MAX`(900KB) 就**逐級瘦身**——
    level 1 丟 `roadCoords`、level 2 `coords` 壓頭尾、level 3 丟 `coords`（**只留車資/時間/付款/里程等紀錄，紀錄永不犧牲**，
    只犧牲可畫路線）。`syncDay`/`overwriteDays`/`deleteTripFromCloud` 三個 `set` 都走它；瘦身時跳一次 `ℹ️ 已壓縮路線後備份`
    （`trimmedDays` 去重）。極端趟數（紀錄本身>1MB）仍可能超限＝盡力、原 `warnedDays` 失敗提示保留。測試 `fitcloud.js` 18 項
    （level 0/1/2/3 升級、每級紀錄完整、最後 ≤ 上限、不改原始物件）全過。
    **待辦（使用者要求）：多帳號資料合併**——使用者歷史散在 6 個 uid（以前換帳號/匿名登入造成）；想全部併到一個正確 uid。
    跨 uid 讀取受 Firestore 規則擋，需用 **firebase-admin 服務金鑰**寫一次性遷移腳本（union 合併、不刪來源、先 dry-run），由使用者自己跑。

## 部署流程（每次都要完整走完）

1. 升版號 **4 個地方**：`js/app.js` APP_VERSION、`index.html` INDEX_VERSION、
   `version.json`、`sw.js`（版本註解＋`VER` 快取名）
2. commit 到 `claude/mobile-website-version-Sl6cq` 分支並 push
3. **同一個 commit 也要 push 到 `gh-pages`**：`git push origin HEAD:gh-pages`
4. **必須驗證 Pages deploy conclusion=success**（常有暫時性失敗；失敗就空 commit 重觸發）。
   GitHub MCP `actions_list` 回應超過 token 上限 → 用 python 解析存檔的 JSON
5. 使用者更新方式：完全關閉 App 再開兩次（SW 換版：第一次安裝、第二次生效）

## 功能總覽（最新狀態）

- **行程記錄**：手動開始/結束（自動彈窗已停用 AUTO_PROMPTS=false）；背景 GPS
  （@capacitor-community/background-geolocation）；GPS 品質閘門（精度>40m、瞬移>50m/s 不記錄）；**靜止抖動過濾（v1.1.484，`geo-gate.js isStillJitter`）**：GPS 速度<2 m/s 且離上一個已記錄點<精度×1.5（夾 8~20m；停等中遲滯放大到 20m）→ 不記錄不畫線，根治停紅燈路口小圈＋停等假里程；只動原始收點，snap.js 不動
- **鎖定畫面/動態島**：Live Activity（native/LiveActivityPlugin）即時顯示時間/里程，
  `maptrip://start|end` URL 一鍵開始/結束；Android 浮動視窗對應
- **貼路（snap）**：OSRM 公開伺服器。`/match` 自適應降階取樣 95→60→40→25
  （TooBig 時逐級縮小；**2026-07 起連 25 點也常被拒＝伺服器收緊**）→ 後備 `/route`
  以取樣點當途經點。**三重防假路線**：`_dropSpikes` 孤立飄點剔除（繞行比>2.5 且多繞 60m）、
  `_snapSane` 長度檢查（match 1.4×+500m；route 更嚴 1.2×+200m）、`tripPath()` 顯示層防線
  （roadCoords 超長不顯示）。`healBogusRoads` 每次開機掃描修復＋`slimTripForStorage`
  在同步入口剝除假路線（否則合併評分讓假路線永遠贏、造成同步無限來回）。
  貼路成功後 coords 壓縮成頭尾（原始軌跡不可復原）。失敗重試上限 `_snapN` 15 次。
  失敗 toast 已隱藏（僅診斷模式顯示，記進黑盒子）
- **貼路已還原成 v1.1.471 行為（v1.1.474）**：v1.1.472（慢速不貼路＋`snapCovers` 貼路太短棄用）與 v1.1.473（「其他」不貼路）
  上線後使用者回報「路線會飛走」，要求**整個改回討論前的狀態** → `snap.js/recorder.js/app.js` 貼路相關逐字還原到 v1.1.471。
  背景：OSRM 只有 driving 模式，登山步道會被貼到平行車道（12/3 瑞岩溪實例）——此問題目前**未處理**，若要再做需先跟使用者確認方案、
  並先重現「飛走」原因（推測：被棄用的貼路改顯示原始 GPS 軌跡，飄點造成線段亂跳），不要直接重上 v472/v473 的做法。
- **存成「其他」不貼路（v1.1.475，使用者最終指定、只改這一點）**：以 v1.1.474（＝v1.1.471 貼路）為基礎，**snap.js 完全不動**；
  `recorder.finalizeSavedTrip` 遇 `paymentMethod==='other'` 直接不呼叫 snapToRoads、不排 60 秒重試（失敗分支的飄點清理照舊）；
  `app.js retrySnapBacklog` 選工作時跳過「其他」。現金/刷卡/簽單行為與 v1.1.471 完全相同。
  **限制**：背景結束（金額稍後補）或存檔後才改成「其他」的趟，存檔當下已貼路、原始軌跡已壓成頭尾。測試 scratchpad `recother.js` 3 項。
- **GPS 飄移群清理（v246）**：都市峽谷反射／停等紅燈會產生「來回鋸齒／小圈」飄移群。
  `_dropSpikes` 視窗式（往前看 4 點）收掉整叢飄點，判準＝繞行>2.5×且多繞60m，
  且（端點<35m＝甩回原地 或 垂距apex>端距2× ＝尖刺），並要求「第一個中間點自己就偏離>15m」
  避免連坐正常直行點。`_cleanTrace` 迭代 4 趟（安全閥：≥25 點才防過度清理）＋垂距 `_perpM`。
  真實繞街廓/轉彎（有前進、apex≈端距）不誤刪。貼路失敗時（OSRM 現況常拒）在
  finalizeSavedTrip/retrySnapBacklog 失敗分支就清理原始軌跡並重畫；`healZigzagTraces`
  開機一次性清既有未貼路趟（`maptrip_zigfix` 版本旗標，不受 _snapN 上限限制）
  - **停等紅燈原地飄移「圈」收斂（v276）**：`_dropSpikes` 只往前看 4 點，但紅燈久等會堆出
    「幾十個點的一小圈」（使用者實例：路口一個小方框），遠超 4 點窗、收不掉。新增 `collapseStalls`
    （geo-clean.js）：從上個保留點 a 出發，若一段路徑「在小範圍內（離 a <CAP=100m）繞了不少路
    （via>=100m）、點數>=5 後又繞回 a 附近（<35m）」＝原地飄移 → 整叢收成一點。**CAP=100m 是關鍵
    護欄**：真的繞街廓（半徑通常>100m）先超過 CAP 而不被收，只收侷限小圈。`cleanTrace` 先跑
    collapseStalls 再跑 dropSpikes，且 collapseStalls 的收斂**不納入 40% 安全閥**（否則長紅燈的合理
    收斂會被誤判還原）。`maptrip_zigfix` 旗標 v246→v275 重跑一次修既有趟。測試 `geoclean.js` 8 項
    （直線/真街廓/正常轉彎不誤傷、紅燈圈收掉、頭尾保留、dropSpikes 舊行為不變）全過
- **單趟預覽（今日與歷史）**：一律切白色無標示底圖，退出還原。今日路線藍色、歷史黑色。左右滑切趟。截圖鈕
  - **歷史預覽地圖手勢鎖定（v1.1.413；v1.1.414 修卡頓）** `js/preview-gestures.js`（MaptripPreviewGestures，純函式
    `lock/unlock/recenter`）：歷史檢視（**單趟預覽＋整日預覽**）都「**鎖平移、但保留平滑的雙指縮放**」
    （使用者要「雙指縮放但不開放平移」）。`lock`＝`dragging.disable()`＋`touchZoom.enable()`；`unlock` 對稱還原
    （縮放本來就是主地圖預設）。app.js `showTripSolo/exitSoloMode`（原本就鎖，改成呼叫模組）與
    `previewDay/exitDayPreview`（**新增**：整日預覽原本可平移可縮放→改成鎖平移）都呼叫此模組。單趟的
    `_soloMulti` 觸控守衛（多指手勢不誤判切趟/退出）維持不變。
    **v1.1.414 血淚**：v413 用 `map.centerZoom` facade（以畫面中心縮放）——GL 版靠「每次 move 就 `setCenter()`
    把中心拉回」的守衛達成不平移，但那會**打斷 MapLibre 縮放動畫→縮放「一格一格」不滑順**（使用者回報）。改成
    **直接用地圖原生縮放**（GL＝touchZoomRotate、Leaflet＝touchZoom，皆平滑跟手），只關拖曳＝不平移；雙指縮放本來
    就以兩指中點為錨（屬「縮放」非「平移」）、單指無法拖動地圖。`recenter` 改 no-op（不再需要中心守衛）、呼叫端已移除。
    app.js init 的 `centerZoom` facade 與 gl-compat 內建 centerZoom 現已無人使用（保留不刪、無害）。測試
    `previewgest.js` 18 項（lock/unlock 對稱、**回歸：lock 絕不呼叫 centerZoom＝守衛不回歸**、recenter no-op、
    無 touchZoom 後備、null 安全、例外隔離）全過。
  - **底圖來源（血淚，換過三次）**：①原用 CartoDB `light/dark_nolabels`，但 **Carto 2026 起免費底圖需付費 API key** →
    「API KEY REQUIRED」浮水印（使用者回報）。②v1.1.360 換 **Esri Light/Dark Gray Base**（免 key），但實測**其實內建街名＝有字**、
    且**無 retina（@2x）圖磚**→ 高解析手機螢幕上街名字糊（使用者回報）。③**v1.1.362 改用主地圖同一套 Google 圖磚
    ＋ `apistyle=s.e:l|p.v:off`（隱藏所有標示：街名/地名/POI 圖示/路標全關）＝只有道路的乾淨無字地圖**——使用者要「只有地圖、
    完全無字無圖示」，且無字＝無「字糊」問題。`NOLABEL_LIGHT=NOLABEL_DARK`（Google 道路圖淺色，淺/深共用；tileLayer 用
    `subdomains:'0123', maxZoom:20`，同主地圖，各縮放皆有原生圖磚→不放大不糊）。**主地圖仍是 Google `lyrs=m`（有字）。**
    截圖底圖（screenshot.js 3 處）**仍是 Esri Dark Gray Base**（深色卡片需深底；使用者未反映截圖問題，暫不動；
    `crossOrigin='anonymous'` 下無 CORS＝跳過該磚→深底，不崩）。沒 CSP、SW 不攔這些 host。
    **注意 apistyle 是 mt.google.com 非官方參數**：若某天失效＝顯示回有街名（不會浮水印/破圖）。
- **今日圖層三態 `_todayMode`**：normal／hidden（歷史檢視整組隱藏）／solo（今日單趟：
  線 0.12 淡化、**點整組隱藏**）。任何狀態下的重畫（drawTripLine/drawGapLine）都套用當前狀態。
  **GL 陷阱**：MapLibre 每次 render 重寫 marker 元素 style.opacity → 隱藏 marker 必須用
  display:none（shim `Marker.setOpacity(0)` 已改為 display）
- **折線脫鉤修正（v247，標準地圖）**：leaflet-rotate 手勢式「縮小＋旋轉」後 SVG 折線幾何
  有時沒重算、整條飄離底圖（點/標記正常，只有線脫鉤；投影本身正確）。`redrawAllLines()`
  在 zoomend/moveend/去抖 rotate 後強制以目前投影重畫所有折線（allMapLayers/soloLayers/
  dayPreviewLayers/replayTempLayers/activePolyline）。GL 模式 redraw 不存在自動略過
- **休息空檔不連線、放 ☕（v1.1.455）**：今日路線兩趟之間原本一律畫紅虛線貝茲曲線（`drawGapLine`）。
  使用者要「有休息時結束與開始不要連起來」→ 空檔達休息門檻（`MaptripUtil.isRestGap`＝兩趟間隔
  `≥ GAP_REST_MIN`＝90 分，**與 workMs 自動扣休息同一門檻**）就**不連線、改在空檔中點放一個 ☕**
  （使用者選：不寫時間）；短空檔（等客/排班，<90 分）仍維持紅虛線。`util.js isRestGap(a,b)`（純函式、
  缺 start/end 時間＝不算休息照舊連線）、`icons.js makeRestIcon()`（白底圓＋☕ divIcon、anchor 置中）、
  `app.js drawRestCoffee(from,to)`（marker 入 todayMarks pane＋`_applyTodayMode`，隨今日圖層一起隱藏/淡化）、
  `drawTripGap(prev,cur,from,to)` 分流。兩個呼叫點 `saveTripFinal`（新完成一趟）、`loadTodayFromStorage`
  （開 App 重建今日路線）都走 `drawTripGap`。**範圍＝今日路線**；歷史整日預覽本就每趟各自畫、無連接線。
  測試 `restgap.js` 14 項（isRestGap 門檻 89/90/120 分邊界＋缺時間＋負空檔、makeRestIcon 含 ☕、分流 marker/line）全過。
- **開始後跳轉 App（v1.1.459）** `js/autonav.js`（MaptripAutoNav）：選單⚙️設定「🧭 開始後跳轉 App」＝總開關＋各 App 開關
  （預設 55688 司機版／Google 地圖開、Apple 地圖關）。前景按開始→底部選單選 App（只開一個＝直接跳）；scheme 1.5 秒沒跳走→後備網址
  （55688 官方 scheme 查無：依序試 4 個候選、每個 1.2 秒，都沒跳走→`itms-apps://` App Store 頁；**可填「iPhone 捷徑」名稱＝最穩的直接跳法**，排最先試）。
  App 殼內一律 `location.href` 開（**WKWebView 的 window.open 只在點擊當下放行**，v1.1.460 血淚）；黑盒子 `autonav:try/ok/fallback/fail`。
  **v1.1.462 結束收款後跳 55688**：同面板「結束收款後」開關 `maptrip_autonav_end`（預設關）；`recorder.finalizeSavedTrip` 存完車資呼叫
  `MaptripAutoNav.onTripEnd(pm)`，現金／刷卡／簽單＋前景才跳（「其他」不跳），延遲 500ms 讓存檔先跑。
  **v1.1.463 結束段改成跟開始一樣**＝總開關＋各 App 開關（`maptrip_autonav_apps.end`，預設只開 55688），開 ≥2 個跳「收款完成！」選單；捷徑名稱兩段共用。
  **v1.1.464 主頁右上角快捷鈕**：`#top-actions` 前插 `#an-bar`（色塊字標按鈕 55/G/U/A），各 App 開關 `prefs.bar`（預設 55688／Google）；
  **v1.1.465 使用者要求拔掉 Uber**（舊設定殘留 uberdriver 無害、不顯示）。另有**自訂 App**（`prefs.custom`，名稱＋iPhone 捷徑名稱，任何 App 都能開，開始/結束清單也有）。
  `_fitBar` 頂列放不下先縮（`an-tight`）再從尾端藏鈕（390 寬約放 3 顆），MutationObserver 盯 `#top-left` 文字變化重量。測試 `autonavbar.js` 35。
  **v1.1.466 官方 App 圖示**：裝置上用 iTunes lookup（storeId 批次）/search（自訂 App 用名稱）**JSONP** 查 App Store 圖示（沙箱連不到 itunes，測試用 route mock），
  快取 `maptrip_appicons`（7 天；查不到 1 天後重試；網路失敗不寫快取）；`<img>` 疊在色塊字標上，載入失敗 onerror 移除＝退回字標。測試 `autonavicon.js` 18。
  **v1.1.467 安卓**：`FloatingWindowPlugin.java` 加 `setShortcuts({apps:[{id,label,pkg}]})`（浮窗下方等寬捷徑鈕、系統真圖示、沒裝不顯示、車資鍵盤時藏）＋
  `launchApp({pkg})`（套件名稱直接開；有浮窗權限＝背景也能開）。網頁 `autonav.js` 安卓優先 `launchApp`，失敗/舊版殼→`androidUrls`/`androidFallback`
  （Google 一般網址、55688 `market://`）；`syncFloat` 跟 `prefs.bar` 同步（簽章去重）。**需 manifest `<queries>`（Android-打包說明 4.7）＋重編安卓**。
  javac＋假安卓類別編譯通過、Capacitor 6 API 簽章已對；測試 `autonavandroid.js` 20（模擬安卓新/舊殼/未安裝、iPhone 不受影響）。詳見 `docs/開始後自動開Google地圖-交接.md`
- **記帳**：每趟車資、現金/刷卡/其他（其他可填備註 label；改回現金/刷卡會清 label）、
  抽成 commission、叫車費 dispatch
- **叫車費切換 + 抽成延後填（v249；v250 預設有）**：叫車費改成單一切換按鈕（`toggleDispatch`），
  開＝`DISPATCH_FEE`（10 元）、關＝0；載入舊趟若 dispatch>0 則沿用該趟金額。
  **v250 起行程完成對話框預設「有」10 元**（`showFareDialog` 用 `_setFareExtra(0, DISPATCH_FEE)`），
  沒叫車費再點一下關掉；編輯舊趟仍照該趟原值。
  行程完成當下**不再問抽成**（抽成兩天後才知道；`_showCommissionField(false)` 隱藏該欄），
  改在歷史批次補。編輯對話框仍顯示抽成欄。
- **批次編輯抽成（v249）** `app.js openCommissionBatch/saveCommissionBatch`：歷史每日標題列
  新增「抽成」鈕，開底部 sheet 列出當日各趟（時間／車資），各自填不同抽成、一次「全部儲存」，
  逐筆 `_pushCommission` 上雲並 `syncDays`。純 DOM 面板（`#commission-sheet`，樣式在 style.css）
- **紙本簽單（v1.1.440）** `fare-dialog.js bindCashButton`：行程完成/編輯對話框的「現金」鈕**長按 500ms**切換
  現金⇄紙本簽單（咖啡色、震動回饋），單擊立即用目前模式存檔。簽單＝`paymentMethod 'voucher'`，**單獨統計、計入總計/營收**，
  沒有簽單就不顯示：`util._fareStats`（回 voucher）/`_fareLineHtml`（簽單欄夾在刷卡與現金之間，因歷史清單在「現金」後換行）/
  `_payTag`、`finance.monthReport.voucher`、`bookkeeper._daySummary.voucher`、export-excel/trash 標籤。
  **長按坑**：觸控後瀏覽器補發的模擬 mousedown（1 秒內）要忽略、長按後 700ms 內的 click 要忽略（否則放手誤存檔）；
  iOS 加 `-webkit-touch-callout:none`。測試 `voucher.js` 23 項（CDP 真觸控長按＋補發 click、滑鼠長按、舊版重現 5 失敗）。
  **v1.1.442 記帳者＋Excel**：`bookkeeper.js` 篩選列「簽單」chip（**當月有簽單才出現**）、`_resolve`/`saveComm` 接受
  `payOverride='voucher'`（改付款下拉＋補登下拉加「紙本簽單」；簽單不鎖抽成，只有現金鎖）；`export-excel.js summaryRows`
  **任一月有簽單才在「刷卡」後插「簽單」欄**（沒有＝欄位同以前）。司機端 `applyCommission` 本來就接受任何 payOverride、
  Firestore 規則不限值 → 不用改規則。**未做**：Google Sheets 每日上傳（sheet-sync pushDay）未另傳簽單欄（總計已含）。
  測試 `bkvoucher.js` 17 項全過零 pageerror。
  **v1.1.443 使用者改需求：簽單「算在刷卡裡」＋整列紅框**：`_fareStats`/`monthReport`/`_daySummary` 把 voucher 併入 card
  （仍回 `voucher`＝其中簽單多少），**不再另列「簽單：X」**、Excel 月彙總不另開簽單欄（逐趟明細付款仍寫「紙本簽單」）。
  簽單趟整列紅框：司機 `.trip-row.voucher-row`（inset 2px #d93025＋淡紅底；外距 6＋內距 12＝原 18 → 內容寬度不變不換行；
  深色 #f28b82）、記帳者 `.bk-trow.voucher`；「簽單」標籤紅底白字、長按切出的「紙本簽單」鈕改紅色。記帳者「簽單」篩選鈕保留。
  （上面 v1.1.440/442 的「單獨統計／咖啡色／Excel 簽單欄」描述已被本版取代。）`voucher.js` 24、`bkvoucher.js` 17 全過。
- **收支報表** `js/finance.js`：月營收（排除「其他」）、淨收入＝營收−抽成/叫車−支出、
  時段/星期分析、支出 CRUD（localStorage maptrip_expenses）
  - **業績分析（v1.1.468，使用者「全上」）** `js/perf.js`（MaptripPerf，純函式、可測）＋ finance.js 分析分頁擴充：
    收支報表頂部加 **「日/週/月/季/年」期間切換列**（`_ptype`/`_anchor` 取代單月 `_month`；`‹ 標籤 ›` 走 `shiftPeriod`），
    兩個分頁都吃期間。`perf.periodInfo` 回 {start,end(不含),label,prev,next,inRange}（日期字串字典序比較）；
    `perf.money(days,keys,commissions,expenses)` **與 `monthReport` 完全同口徑**（代收取消費淨 0、簽單算刷卡、小費分流、
    抽成/叫車 fallback）——**血淚**：支出要由呼叫端先依期間過濾再傳入（keys 只含「有趟的日」，用 keySet 濾支出會漏算無趟日支出；
    有 lock-test 盯著 `money==monthReport`）。`perf.analyze` 回：時間效率（載客/空車 idleRatio＝1−loaded/work、趟間等待 avgGapMin、
    下車後空跑 avgDeadKm＝相鄰 GPS 趟「上一趟迄點→下一趟起點」haversine、載客時薪＝營收/載客時數）、**各時段時薪**（8 桶，
    分母＝該桶趟的 `util.workMs` 扣長休息，非營收）、**星期×時段時薪熱力圖**（7×8，綠高紅低 hsl 內插）、
    短趟盈虧（<NT$150 佔比/實際時薪/接駁空跑）、byHour/byDow 營收，另有 `advice()` 自動行動建議與 `aiText()` 純統計摘要。
    分析分頁新增：時間效率卡、各時段時薪、熱力圖、短趟盈虧、行動建議、**「📋 複製業績數據·給 AI 討論」綠鈕** `copyAi()`
    （navigator.clipboard＋textarea 後備；**不含座標/個資**，解決「我讀不到使用者即時 DB」→ 讓他貼到對話要個人化建議）；
    **保留**原本每小時淨收入等四卡、各時段/各星期營收圖、上車熱點。`monthReport` 單一算錢來源不動＝記帳者報表不受影響。
    熱力圖 cell 也接上 `bindChartTips`（`.fin-bar,.fin-hc.cell`）。載入序：util.js→perf.js→finance.js。
    測試：`perftest.js` 56（periodInfo 各型態、keysInRange、money lock-test、analyze 數學、aiText 無座標、空資料不崩）、
    `perfwire.js` 33（開報表/5 顆期間鈕/分析全區塊/複製給 AI 產純統計＋toast/日週季年切換＋前後導航）全過零 pageerror。
    **建議班表（v1.1.469）**：`perf.analyze` 回 `schedule={go,rest}`（`_scheduleFrom(heat,refHr)`：挑時薪明顯高於/低於
    整體 ±15% 的格，**最少 2 趟**門檻去雜訊、不夠格時放寬 ≥1，各最多 4 格）；熱力圖格加 `n`（趟數）。UI：熱力圖
    建議出車格加白點 `.hm-dot.go`、可休息格加黑點 `.hm-dot.rest`，下方「建議班表」`renderSchedule`（🟢多出車／🔴可休息
    列出「週X 時段 NT$X/hr」）；`aiText` 也帶「建議多出車／可休息」兩行。測試擴到 perftest 66＋perfwire 36 全過零 pageerror。
    **排除極端值（v1.1.470）**：一張爆賺長程會把某時段/格子時薪灌成假金礦。`perf.analyze` 用 **IQR 法**
    （`_iqrCap`＝Q3+1.5×IQR，**<8 筆回 Infinity＝不裁**）算車資門檻，算「各時段時薪/熱力圖/建議班表」時把超過門檻的
    車資**壓到門檻（winsorize，非刪除）**；`avgGapMin/avgDeadKm` 也 winsor（擋 GPS 飆值/長空檔）。**只影響比較指標，
    實際收入(money/營收/各時段營收圖/perHr*)完全不動** → lock-test 仍成立。回 `fareCap/cappedN`；UI「各時段時薪」與建議班表
    標「已排除 N 筆極端車資」，aiText 同。`opts.trimOutliers=false` 可關。測試 perftest 74（IQR 門檻/裁切偵測/收入不受影響/
    時薪裁後較低/小樣本不裁）＋perfwire 37（極端值標註）全過零 pageerror。
    **營收時薪對照（v1.1.477）**：使用者問「分析的每小時淨收入跟歷史紀錄 $X/hr 對不上」→ 不是 bug：兩者分母同為 `util.workMs`，
    歷史＝總車資/工時（不扣），分析＝`perHrNet`＝(營收−抽成−叫車−期間支出)/工時。在「每小時淨收入」卡下加小字「營收時薪 NT$ X」
    （`perHrGross`，與歷史同口徑）方便對照。極端車資 winsorize 只影響各時段時薪/熱力圖/班表，不影響這些卡。
    **待辦**：短趟門檻、桶定義、熱力圖配色可依回饋微調；aiText 可再加天氣/油價等情境；建議班表可加「淨時薪」版本；
    極端值門檻倍數（目前 1.5×IQR）可做成可調。
  - **v290 長條圖長按看金額**：分析頁「各時段營收／各星期營收」長條圖手機看不到金額（`title` 只在桌面 hover）。
    新增 `bindChartTips`（`render` 畫完分析頁後綁；委派在 `#finance-body` 只綁一次、跨 render 有效）：每根長條
    加 `data-tip="時段/星期　NT$ 金額　N 趟"`，**長按 220ms** 顯示深色金額氣泡（`#fin-tip` 掛 document.body、
    position:fixed 不被 overflow 裁切）、放開隱藏；長按前明顯移動>10px＝在捲動→取消（不誤觸）。標題加「長按看金額」提示。
    純 UI，`_bindChartTips` 供測試（`fintip.js` 10 項全過零 pageerror）
  - **v291 司機主動更新記帳者抽成**：司機看不到記帳者填的抽成（平常靠 onSnapshot 即時同步，但要開著 App 才收到）。
    收支頁加「↻ 更新記帳者填的抽成」鈕 `MaptripFinance.pullComm` → `sync.js` `pullCommissions`（一次性 get 自己的
    `commissions` 集合、逐筆 `applyCommission` 套進本機各趟 `t.commission/t.dispatch`、回傳套用筆數）→ render + toast。
    保護路徑：無雲端/未登入各自 toast 不丟例外。測試 `misc290.js`
- **工作時間排除「其他」（v291）** `util.js workMs`：工時＝首趟起→末趟訖，之前「其他」（自用/非載客）若是當天
  第一或最後一趟會**灌水工時**。改成先濾掉 `paymentMethod==='other'` 與無 `startTime/endTime` 的趟（手動補登）再算
  span。影響 finance 每小時淨收入、bookkeeper 工時。測試 `worktime.js` 9 項全過
- **截圖「其他」勾選框（v291）** `screenshot.js`：日截圖原本用 `confirm()` 問要不要含「其他」。改成**預設不含**、
  預覽上加勾選框 `#shot-other-cb`「包含『其他』紀錄」（`_showOtherToggle` 依當天有無「其他」顯示/隱藏；勾選即
  `captureTripsScreenshot(_shotDayKey, checked)` 重畫）。整天都是「其他」→ 無法排除則自動包含。單趟截圖不顯示此框。
  測試 `misc290.js`（勾選框存在/預設隱藏/文案）
- **記帳者補登紀錄同步到司機（v328，#1）** `js/manual-trips.js`（MaptripManual）：記帳者代補登的
  `manualTrips` 用**顯示層合併**併進司機的今日/歷史（標「手動」、司機可刪），**絕不寫進 days**（避免污染雲端、
  避免被司機存檔蓋掉）。記憶體＋localStorage 快取；`set/forDay/mergeDay/mergeInto/days/remove/clear`，手動趟標
  `_manual`、依 startTime 排序、GPS 原物件不改。`sync.js` 司機登入後訂閱自己的 manualTrips → `MaptripManual.set`
  → `refreshAfterSync`（`unsubManual`，換帳號 clear）。`app.js` renderTripSheet/renderHistorySheet 併入（含
  只有手動的日子取聯集）、GPS 列用真實索引呼叫既有 handler、手動列走 `deleteManualRow`→`deleteManualTrip`；
  金額算進當日總計。`finance.js` `revenueOfMonth` 用 `MaptripManual.mergeInto` 把手動車資算進月營收（工時 workMs
  內部排除手動）。測試 `manualmerge.js` 13 項。
- **授權記帳者改車資（v328，#3）**：記帳者改的車資存成**覆蓋值** `fareOverride/payOverride`（放 `commissions/{tripId}`
  文件），司機 App 讀到就套用。`sync.js` `writeCommission(...,extra)`＋`getAccess/setAllowFareEdit`；`readDriverData`
  回 `allowFareEdit`；commissions 監聽/`pullCommissions` 帶 override 給 `applyCommission`（app.js 擴充：套 fareOverride
  →`t.fare`（清 `_roadBad`）、payOverride→`t.paymentMethod`，沿用「寫 days＋存檔」路徑，收支自然一致）。司機端同步面板
  加「允許記帳者修改車資」開關（`meta/access.allowFareEdit`，**預設關**）。
  `bookkeeper.js` 授權時編輯列才出現車資輸入框、存檔寫 fareOverride、列顯示覆蓋車資（`edited` 標記）。
  **v330 修兩點（使用者回報）**：①開關本來放在**同步面板**、使用者在「記帳者」面板找不到 → **移到記帳者面板
  『授權我的記帳者』區**（`bookkeeper.js toggleFareEdit`/`_fareToggleHtml`；`sync-ui.js` 的版本已移除）；②記帳者
  首頁開啟慢 → `renderHome` 的 `listBookkeepers/listLinkedDrivers/getAccess` 三讀改 `Promise.all` 併發
  （processInviteClaims 仍先跑，因有寫入副作用）。交接文件見 `docs/記帳者-功能與交接.md`。測試 `bkfaretoggle.js` 8。
  **安全根在 Firestore 規則**：commissions 寫入含 `fareOverride/payOverride` 需 `allowFareEdit==true`（見規則參考 doc
  第 9–11 項，**務必第二帳號實測**）。測試 `farebk.js` 10、`applyoverride.js` 13（抽提 applyCommission 驗覆蓋邏輯）。
- **上車熱點 × 時段（v248，在「分析」分頁）** `js/finance.js`：把每趟 `coords[0]`
  上車點聚成 300m 網格，跨全部歷史（不受月份篩選，因熱點需要量）＋一天切 8 段
  （清晨/早尖峰/上午/中午/下午/晚尖峰/晚間/深夜，深夜跨午夜）。呈現「各時段最熱上車點」
  （回答哪個時段在哪個地點人最多）與「上車熱點排行」（趟數／均車資／尖峰時段）。
  地名用 Nominatim reverse（`zoom=16&accept-language=zh-TW`）非同步補上，快取在
  localStorage `maptrip_geocache`（key＝小數 3 位；空字串也快取避免重打），依用量規範
  每筆間隔 1.1 秒、已快取者不等待；離線／失敗顯示「未命名地點」但趟數統計照常。
  排除「其他」付款。純函式 `MaptripFinance._analyzePickups/_bucketIndexOf/_pickName` 供測試
- **找客熱區（v245，v249 改即時）** `js/hotspots.js`：FAB 開啟。**v249 起優先即時**：
  直接讀當下位置與時間，用 `buildHistoryNow` 只取「當前時段（同 8 段桶）＋附近 2km」的
  歷史上車點，就地 350m 聚類、近期加權排名，**秒出免等網路**（這才是使用者要的即時感）。
  只有這個時段還沒有歷史時，才退回 Overpass 附近場所估算（原行為）。面板依 `meta.mode`
  切文案／顯示趟數。純函式 `MaptripHotspots._buildHistoryNow/_bucketOf` 供測試。
  **v261 精進（研究背書：day-of-week 為需求預測前三大特徵）**：①**星期幾/假日加權** `dayFactor`
  ——同星期幾 ×1.4、同日型（都休或都上班）×1.0、日型不同 ×0.65；②**軟時段窗**取代硬分桶
  （±2h，1h 內滿權，修「差幾分鐘就整筆漏掉」）；③**最少 2 趟門檻**去單筆雜訊（全單筆才放寬）；
  ④**2026 國定假日表** `isOffDay`（假日需求型態≈週末，**表僅 2026、每年需更新**）。
  `_isOffDay/_dayFactor` 供測試（自檢 22 項全過）。天氣（下雨，Open-Meteo 免金鑰）暫緩
- **共享找客熱點／車隊（v337，Phase 1「私人小圈」）**：讓司機除了自己的熱點，還能看到**車隊隊友**的上車熱點。
  池子**只存去識別化格子**——300m 網格 × 8 時段 × 平日/假日，欄位 `{gLat,gLng,dayType,bucket,count,updatedAt}`，
  **無 uid／精確座標／車資／時間點**。三層設計：
  - `js/hotspot-share.js`（`MaptripHotspotShare`，純函式）：`cellFields/cellId/dayType/bucket`、`aggregateHistoryCells`
    （回填聚合，同格合併＋依次數排序＋cap 500）、`ownCellsNow`（自己當前時段上車點聚格）、`teamCells`（隊友格 k-匿名
    ≥2＋半徑過濾＋近 30 天×1/更舊×0.5）、`mix`（自×2＋隊×1 同格合併排名，source∈own/team/both）。測試 `hotspotshare.js` 23。
  - `js/sync.js`：`myTeam/setShareHotspots`、`createCarTeam/createTeamInvite/joinCarTeam/leaveCarTeam`（比照記帳者邀請碼，
    `groups/{gid}` + `members/{uid}` + `groupInvites/{CODE}`）、`contributeHotspot`（完成一趟載客 +1；前端去重一趟一次＋
    **每日上限 300** `_capTake`）、`readGroupGrid`（`dayType==+bucket==+gLat 範圍` 複合查詢，**需建索引**）、
    `backfillTeamGrid`（聚合＋分批 400/批＋單次上限 500）。prefs 存 `users/{uid}/meta/prefs`＋本機鏡像 `mt_hs_prefs`；
    換帳號清快取。純函式 `_teamClaimBlock/_capTake` 測試 `hsteam.js` 21。
  - `js/hotspots.js` 面板：頭列「🚕 車隊」鈕開 `#hs-team`（沒隊＝建立/輸入邀請碼；有隊＝分享開關/邀請碼/回填/退出）；
    `run()` **先秒出「我的」歷史熱點、再非同步 `upgradeToMixed` 升級成「混合」**（列上 own/team/both 來源徽章）。
    只分享熱度、不分享行程。接線測試 `hotspotpanel.js` 20。
  - `js/recorder.js` `finalizeSavedTrip`：完成一趟載客（有上車點、非「其他」）→ 呼叫 `contributeHotspot`（有加入車隊＋開分享才寫）。
  - **安全根在 Firestore 規則（見 `docs/共享熱點-firestore規則參考.md`）**：只有隊員能讀寫該隊 grid、count 只增不減、
    grid 不含個資、邀請碼隊員才能建。**務必先建複合索引（grid: dayType+bucket+gLat）＋第二帳號 Playground 實測再發佈**。
    設計草稿 `docs/共享熱點-設計草稿.md`。三支測試共 64 項全過零 pageerror
  - **Phase 2 全體去識別化池（v338）**：新增 `hotspotGrid/{cellId}`（頂層集合，結構同車隊 grid），**任何登入者可讀可寫、
    count 只增不減**；偏好 `prefs.shareGlobal`（與車隊 groupId 獨立、兩池可同開）；k-匿名門檻更高＝5
    （`hotspot-share.globalCells`，`GLOBAL_MIN_COUNT`）。`sync.js`：`setShareGlobal/shareGlobalOn/readGlobalGrid/
    backfillGlobalGrid`；`contributeHotspot` 改成車隊＋全體**各自都寫**（同趟去重一次、共用每日上限 300）；grid 讀寫抽出
    `_readGrid/_backfill/_gridSet` 共用（車隊＝`groups/{gid}/grid`、全體＝`hotspotGrid`）。`hotspots.js`：`mix` 擴成
    **三層**（自×2＋隊×1＋全體×1，source∈own/team/global/both），共享面板加「🌐 全體」開關＋回填，`run()` 用 `anyShare()`
    決定升級。**需第二個複合索引 `hotspotGrid: dayType+bucket+gLat`**。**整理好的完整規則在 repo 根 `firestore.rules`**
    （記帳者＋Phase1＋Phase2 一次貼上）。三支測試擴到共 88 項全過零 pageerror
- **限時禁轉路口標注（v343，Phase 1 手動）** `js/restrictions.js`（MaptripRestrict）：手動標「限時禁左轉/右轉/迴轉/禁行」
  的路口＋時段，地圖上標記，且**接近＋正好在限制時段內**才跳提醒。使用者選「兩者都要（先手動、之後補自動 OSM）」＋
  「地圖標記＋接近提醒兩個合一」。**放置＝地圖中心**（gl-compat 的 map click 不帶 latlng，改用 `getCenter` 兩引擎都對）：
  選單「🚫 標注禁轉路口」→ 中央十字＋瞄準列「就是這裡」→ 表單（類型/適用日 每天·平日·假日/時段）→ 存。
  資料存**本機 localStorage `maptrip_restrict`**（Phase 1 未上雲）。時段解析容錯（`07-09`／`07:30-09:00`／多段空白或逗號分隔、
  跨午夜），`_isActiveAt` 判日型＋時段，`_dueAlerts` 每 5 秒讀 `__mtLive.pos`、近 180m＋在時段才提醒、cooldown 120s、
  離開清紀錄。點既有標記可編輯/刪除。app.js：選單 `restrict`→`startAdd`、boot 後 1.5s `MaptripRestrict.init()`（畫標記＋啟提醒）。
  純函式 `_parseWindows/_isActiveAt/_dayScopeOk/_inWindow/_fmtWindows/_dueAlerts` 供測試。測試 `restricttest.js` 29＋
  `restrictwire.js` 17＝46 全過零 pageerror。
  - **Phase 2 OSM 自動抓（v344）**：選單「🛰 自動抓禁轉路口」→ `fetchOSM`：以目前定位（無則地圖中心）為中心
    Overpass 查 `relation["type"="restriction"]["restriction:conditional"]`（多鏡像平行競速、`out tags geom` 取 via 節點座標）。
    `_parseConditional` 解析 `no_left_turn @ (Mo-Fr 07:00-09:00)` 這種 opening-hours 式條件→ `{type,day,windows}`
    （`_dayScope` 判平日/假日、`_timeRanges` 抓時段；只留 noleft/noright/nouturn/noentry，only_* 略過）；`_parseOsmElements`
    取 role=via 節點當路口座標。**OSM 結果與手動分開存**（`maptrip_restrict_osm`，以 id 上覆蓋合併、可重抓/累積、唯讀＝點了只顯示
    資訊不進表單），地圖上**橘色**（手動紅色）＋「OSM」小標。`_allRecs`＝手動∪OSM，drawAll/接近提醒都用它。測試 `restrictosm.js`
    23（conditional 解析/relation→rec/查詢字串/合併/fetchOSM 端到端 route-mock）。**注意台灣 OSM 這類資料稀疏，多數路口抓不到→仍需手動補**。
    **待辦**：未來手動標注可上雲同步。
- **單行道方向顯示（v1.1.355；v1.1.356 改 Google 風格箭頭）** `js/oneway.js`（MaptripOneway）：選單「➡️ 單行道方向」開關。
  **v356 依使用者提供的 Google Maps 截圖改版**：不再畫整條紫線，改成**沿每條單行道每隔約 85m 放一個灰色小箭頭 chevron**
  （每條上限 3 個、全畫面上限 400 個），低調灰（`_arrowColor` 依 prefers-color-scheme：淺色 #5f6368／深色 #c7ccd1），
  箭頭是**完整箭頭「↑」＝尾柄＋箭頭**（`_chevron` 回 5 點 [尾端,箭尖,左翼,箭尖回描,右翼]＝單一折線畫尾柄＋V 頭；v357 是純 chevron「‹」無尾、v358 依使用者要求補尾柄並縮小）。
  **固定公尺尺寸 `ARROW_M`＝5m（總長含尾柄，≈略小於道路寬）**：地理座標本來就隨地圖縮放，故縮小時變小（幾乎看不到）、放大時剛好貼路
  ——使用者要的「符合路的大小、放大才看得到」。（v356 曾用螢幕像素定尺寸 `_metersPerPx`×15，但放大時爆大蓋過整條路、被打回。）
  **血淚重點**：本 App 地圖朝車頭旋轉，
  故**箭頭用地理座標的折線 chevron**（3 點小折線、隨投影旋轉→任何朝向都正確），不用會被螢幕固定的 divIcon 圖示。
  資料＝Overpass 抓「地圖中心半徑 650m 內、`oneway=yes/-1` 的可行駛道路（HW 白名單）」`out geom`（gl-compat 無 getBounds→
  用 around: 中心＋半徑，比照 restrictions.js 多鏡像競速）；`oneway=-1` 反轉節點順序＝行駛方向。只在 **zoom≥16** 顯示、
  移動超過 **300m** 去抖 600ms 重抓、上限 **200 條**。開關狀態存 `maptrip_oneway_on`，boot 後 1.8s `init()` 還原。
  純函式 `_bearing/_dest/_arrowPath/_parseWays/_overpassBody/_haversine` 供測試（node 13 項純函式＋10 項 wire：
  enable→抓取→畫線/方向反轉/縮放門檻/關閉清除，全過）。**待辦**：箭頭密度/顏色可依回饋調；未來可考慮沿長路加中段箭頭。
- **記帳者模式** `js/bookkeeper.js`：邀請碼授權；記帳者唯讀行程、可編抽成；
  雙向即時同步（司機端訂閱 commissions → applyCommission 合併）。
  **v263 修 4 個自檢問題**：①**撤銷持久化**——`removeBookkeeper` 撤銷時把該記帳者兌換過的邀請碼標
  `revoked`，`processInviteClaims` 用 `_shouldAuthorize` 跳過（否則舊 claimedBy 會被自動加回＝撤銷無效）；
  ②**一碼一用** `_claimBlock`——已被別人兌換的碼擋下（同人重複兌換冪等放行）；③**名字注入**——
  bookkeeper.js 的 onclick 改「只帶 uid、名字用 `_bks/_drivers` 查表」（`esc()` 不跳脫單引號，
  名字含 `'` 原本可從 onclick 字串跳出）；④移除司機的提示講清楚「授權仍在，需司機自撤」。
  `_claimBlock/_shouldAuthorize` 純函式供測試（自檢 18 項全過）。
  **安全根仍在 Firestore 規則（不在 repo，我無法實測）**——見 `docs/記帳者-firestore規則參考.md`，
  **務必用第二帳號＋Rules Playground 實測**。待辦：readDriverData 無分頁（重度司機慢/吃額度）、記帳者
  看到的是一次性快照（非即時）。
  **v267 抽成累計小計**：記帳者打開某司機時，`renderDriver` 頂端加「本月抽成／全部抽成（趟數＋叫車）」
  小計卡，答「這個月幫這位司機記了多少」。純函式 `_summary(days,commissions,now)`（commissions 優先、
  0 也優先於行程自帶，`day.slice(0,7)` 切當月）供測試（11 項全過）。B 模式（記帳者模式）取捨底定＝
  記帳者面板＋歷史唯讀＋回放＋雲端同步＋收支報表（含熱點分析），藏 GPS/找客/定位；desktop-mode.js 現況即 B。
  **v268 支出上雲＋記帳者可讀寫刪支出**：支出（加油等）原本只存 localStorage、綁單一裝置 → 電腦看不到手機記的支出、
  收支報表淨利算錯。改**雲端為主＋localStorage 快取**：`sync.js` 新增 `readExpenses/writeExpense/deleteExpense/
  listenExpenses`（`users/{driverUid}/expenses/{expId}`，id＝`<uid>_<ts>` 防撞號）、`readDriverData` 一併回傳 expenses；
  `finance.js` `bindExpenseSync`（開報表時：一次性遷移舊本機支出上雲＋onSnapshot 回填快取，`maptrip_exp_migrated` 旗標）、
  saveAdd/delExp 樂觀更新＋推雲。**兩個必修**（血淚）：①刪除鈕 id 從數字改字串**必須加引號**（`delExp(\'...\')`，
  否則 onclick 把字串當變數→ReferenceError 刪不掉；delExp 改 `String()` 比對相容舊數字 id）；②**換帳號 `resetExpenseSync`**
  （取消訂閱＋清支出快取＋放開 `_expBound`，由 sync `_clearLocalForSwitch` 呼叫，與 v265 行程隔離同類坑，
  不清 `maptrip_exp_migrated`＝裝置級旗標與帳號無關）。**安全根仍在 Firestore 規則**：expenses 開 read+write 給記帳者
  ＝把「看帳全貌＋可刪」給記帳者（使用者「自己人」確認要可讀可刪可改），規則沒部署則新子集合被預設 deny、
  司機連自己支出都同步不上（UI 樂觀更新仍看得到、靜默沒上雲）。務必第二帳號實測規則第 6–8 項。
  純函式測試 `expsync.js` 13 項（遷移/訂閱/saveAdd 字串 id/**刪除鈕真的點得下去**/String 比對刪舊 id/reset/換帳號重綁）全過，零 pageerror。
  **v1.1.480 紙本簽單填了扣%→算現金＋藍框**（使用者要求）：簽單趟有效扣%（記帳者 commissions 覆蓋優先，否則 t.commission）**>0** 就視為已結清：
  「車資−扣%」計入**現金**、不再算刷卡（`voucher` 只剩未結簽單）；營收/扣%/淨利不變。改在 `util._fareStats`、`finance.monthReport`、
  `perf.money`、`bookkeeper._daySummary`（記 `vComm`，總計＝現金＋刷卡＋vComm−扣%−叫車，避免重複扣）。注意：司機端每日「刷卡＋現金」
  會比「總計」少掉這些簽單的扣%（總計仍是毛營收）。列框：司機 `_voucherCls(t)` 加 `.voucher-done`、記帳者 `.bk-trow.voucher.vdone` → 藍框 #1a73e8
  （深色 #8ab4f8）；金額字與「簽單」標籤仍紅。扣% 填 0 不算已結清。
  **v1.1.479 用語：介面上「抽成」全改成「扣%」**（使用者要求）。只改顯示字串（歷史標籤/批次/收支卡/記帳者面板/Excel 欄名/AI 摘要/toast），
  程式變數、資料欄位（commission/comm/commissions 集合）、註解、docs 一律不動。新增 UI 文字請用「扣%」。
  **v1.1.478 支出「自動消失」修復（血淚，同預約 v1.1.420 那類坑）**：使用者回報洗車＋昨天加油「剛打開還在、之後突然消失」。
  根因＝`saveAdd` 推雲失敗被 `.catch(function(){})` 靜默吞掉（沒送上去只留本機），下次開報表 `listenExpenses` 快照**整份覆蓋**快取 → 沒上雲的就不見
  （已用真 finance.js＋假雲端重現）。**不是儲存空間**（行程在 IndexedDB、支出量極小、留下的 12/1、12/3 是有上雲的）。修法：待上傳備份
  `maptrip_exp_pending_<uid>`（未登入記的放 `_local`、綁定時改 id 併入）＋待刪 `maptrip_exp_pdel_<uid>`；快照用純函式 `_mergePending(cloud,pending,pdel,confirmed)`
  ＝雲端∪未確認新增−待刪，並自動重送；`sync.listenExpenses` 改 `includeMetadataChanges` 並回傳 `{fromCache,confirmed}`（**伺服器確認**才放掉備份，
  排隊中寫入被拒會被撤回）。失敗 toast（每筆一次）＋黑盒子 `expense:write fail <id> <code>`／`del fail`／`listen fail`。已消失的那幾筆無法救回（需補記）。
  測試 scratchpad `expfix.js` 14 項（舊版重現 7 失敗）全過零 pageerror。
  **v269 記帳者面板可編輯司機支出**：`bookkeeper.js` renderDriver 加「司機支出」區（列既有＋本月小計、＋記一筆／改／刪），
  沿用 `finance.js` 匯出的 `CATS/CAT_MAP`（單一來源、分類 select 免 re-render 丟輸入）；寫入一律針對 `_view.driverUid`
  （寫到「司機」uid、非記帳者自己）；經 `writeExpense/deleteExpense`。`_expForm/_expensesSection/expAdd/expEdit/
  expSave/expCancel/expDel`，onclick 全帶引號（id 為字串）。renderDriver 存/刪後重讀 readDriverData（同抽成編輯流程）。
  測試 `bkexp.js` 12 項（列出/本月小計/＋記一筆表單/存寫到 driverUid/改帶值/取消/刪針對 driverUid/字串 id，按鈕真的點）
  全過，零 pageerror。
  **v270 記帳者 UI 報表化重寫（依使用者 UI 設計規格/視覺稿）**：`bookkeeper.js` 渲染層整個重寫成報表導向
  （設計 token CSS 變數、tabular-nums、grid 對齊、深色自適應），**邏輯層零改動**（授權/同步/抽成/支出/`_summary` 本質不動）。
  重點：①`renderDriver` 拆成 `loadDriver`（抓 readDriverData）＋`paintDriver`（純畫，**月份切換/編輯免重抓**，改用
  optimistic `_cache` 更新）；②`_summary(days,commissions,ym)` 加月份參數（`_ymOf` 容錯 'YYYY-MM' 或日期字串）；
  ③首頁記帳者視角優先（司機卡片在上、授權 hairline 在下）；④司機檢視：月份 chip（從 days 掃出）＋司機切換下拉
  （`_drivers` 查表、切換免回首頁）＋**未填抽成整列黃底＋待填**（`filled=touched||comm>0||'other'`，其他/自用不標）＋
  點列 inline 展開編輯；⑤邀請碼三步驟卡（30 天效期、複製→✓ 回饋）。**月報表（§5）**：`finance.js` 抽出**單一算錢純函式**
  `monthReport(days,commissions,expenses,ym)`（營收/抽成 commissions 覆蓋/叫車/支出/淨利、排除「其他」、月份過濾），
  `revenueOfMonth` 改走它（工時 workMs 仍就地），**bookkeeper 報表與 finance 共用一份、不分岔**；記帳者面板顯示每月淨利。
  **電腦滿版記帳者模式（§6）**：`bookkeeper.js` `_mount` 雙容器（sheet='bk-body'／滿版='bk-home-body'）＋`mountAsHome(el)`；
  `desktop-mode.js` `mountHome()` 建 **純覆蓋層 `#bk-home`**（鋪地圖上、頂列之下 z=15，**不碰 #map、不 re-init 地圖**——
  比原規格「re-init 地圖」風險低），頂列選單保留＝同步/歷史/收支仍可用（呼應 B 模式保留收支報表）；未登入顯示登入提示。
  測試：`bkui.js` 26（monthReport 淨利/覆蓋/排除 other/月份、首頁、月份 chip 切換、warn 待填、inline 編輯寫 driverUid、
  司機切換）、`bkmount.js` 7（mountAsHome/雙容器/滿版建置/未登入提示）、`desktopcheck` 19、`bksummary` 11、`bkexp` 12
  全過，零 pageerror。**§6 待你最終確認**：目前滿版保留頂選單（sync/歷史/收支可用）；若要「其他全藏」再收。
  **v271 記帳者四項（依 RTFD 設計稿）**：①**登入自動載入**——`app.js renderSyncPanel` 包裝在 review 模式時
  自動 `MaptripDesktop.mountHome()`，登入後不用再手動點「載入記帳頁」、直接落在選司機頁；②**加速選司機**——
  `sync.js readDriverData` 五個子集合（profile/days/commissions/expenses/manualTrips）改 `Promise.all` 併發，
  序列 5 趟 round-trip → 1 批，明顯變快（days 仍不吞錯＝授權關鍵）；③**每日收折＋手動補登＋當日總計**——
  日標題右側顯示「N 趟／抽成 xxx 叫車 xxx」（`_dayTotals`），左側加「＋新增紀錄」「✓ 已完成紀錄（＝收折，本機
  `bk_done_<uid>` 記狀態）」；新增紀錄填車資/時間/付款 → 寫 `manualTrips` 子集合（**不寫進 days**、避免蓋掉司機
  GPS 行程），讀取時 `_mergeManual` 依 startTime 排序插入、標「手動」小字，可刪；④**現金抽成鎖定**——現金列
  inline 編輯抽成 input `disabled` 反灰、`saveComm` 強制 0，現金/其他不標「待填」。純函式 `_mergeManual/
  _dayTotals/_localDay` 供測試；`sync.js` 加 `writeManualTrip/deleteManualTrip`。**安全根仍在 Firestore 規則**：
  `manualTrips` 需比照 commissions 開 read+write 給記帳者（見規則參考 doc；沒部署則補登靜默沒上雲，UI 樂觀更新仍看得到）。
  測試 `bktaxi.js` 25 項（合併/總計/收折/新增排序/手動標記/刪除/現金鎖）全過、`bkui.js` 25 更新為新現金行為、零 pageerror。
  **v272 記帳者三項（續 RTFD）**：①**字級調整**——sheet 頂列＋電腦滿版頂列加 ▼/▲ 兩顆箭頭鈕（`_fontCtlHtml`），
  內文容器用 `zoom` 縮放（rem/em 全跟著變、控制鈕不縮），級距 0.8–1.6、存本機 `bk_fontscale`；`setBody` 每次套用當前 zoom。
  ②**最右欄顯示精簡** `_cCell(cashLock,comm,disp)`：現金（抽成鎖）→只顯示「叫車 N」、沒叫車就「-」；非現金 0/0（完全沒有）→「-」；否則「抽成／叫車」。
  ③**上方兩卡改淨利**——左＝當月淨利、右＝全部淨利（`_netStats(days,commissions,expenses,ym)`＝營收排除 other −抽成−叫車−支出，
  ym=null 為全部），大數字右側疊放「趟數／工時」小字；工時＝每日「有 endTime 的載客趟」頭尾估（手動趟無 endTime 不計、
  休息分鐘記帳者拿不到故 restMin=0，用 `MaptripUtil.workMs`）。純函式 `_cCell/_netStats/_fmtWork` 供測試；
  `bktaxi.js` 擴到 42 項（字級/淨利卡/最右欄）、`bkui.js` 26、`bksummary` 改測淨利卡，全過零 pageerror。
  **v273 每趟列排版微調**：①**車資往左靠**（`.bk-trow .f` 改 `text-align:left`，與最右欄拉開）；
  ②**最右欄改帶標籤** `_cCell`＝「抽成：X／叫車：Y」（現金抽成不適用顯示「-」、沒叫車整格「-」、非現金 0/0 也「-」）。
  `bktaxi.js` 43 項全過零 pageerror。
  **v274 每趟列表格化**：欄名（時間/付款/車資/抽成/叫車）改成**置頂 sticky 表頭** `_thead`，每一列只放數值、
  不再重複欄名（車資欄去掉「車資」字樣只留數字）；抽成/叫車拆成兩個獨立欄（grid 5 欄），
  純函式 `_cells(cashLock,filled,comm,disp)`＝回 `{comm,disp}`（現金抽成「-」、刷卡未填「待填」、0「-」、否則數字）
  取代 `_cCell`。`bktaxi.js` 46 項全過零 pageerror。
  **v275 記帳者三項（依手機截圖）**：①**手機版全螢幕**——`#bk-sheet` 由半截彈出（bottom+max-height:84vh+圓角）
  改 `inset:0` 全螢幕（無圓角、藏 sheet-handle、安全區 padding），開起來直接鋪滿；②**100% 不可左右移動**——
  `#bk-body/#bk-home-body` 加 `overflow-x:hidden`、`.bk-cards` grid 改 `minmax(0,1fr)`（防 nowrap 內容撐爆 track）、
  `.bk-netrow` 加 `flex-wrap` 且 `.val` `min-width:0`，390px 視窗 `scrollWidth<=clientWidth`；③**Android 浮動視窗加叫車費**——
  `native/android/FloatingWindowPlugin.java` 車資鍵盤加「叫車費 $10／無」切換鈕（預設有、每次開鍵盤重設，跟 iPhone 一樣），
  `confirmFare` payload 加 `dispatch`；JS 端 `app.js floatFare` 收 `dispatch`、`recorder.saveFloatFare(fare,pay,dispatch)`
  → `finalizeSavedTrip(...,0,dispatch)`。**Java 需重編 Android app 才生效**（web 端 JS 隨部署生效、舊版不帶 dispatch＝0 相容）。
  `bktaxi.js` 48 項全過（含全螢幕/無水平溢出）零 pageerror。
  **Android 浮動視窗改 App 風格＋深色自適應（純原生，無 web 版號變動）**：`FloatingWindowPlugin.java`
  原本是深灰卡＋深鍵，重繪成比照 `css/style.css` 車資對話框的 App 淺色風格（白卡＋淺灰鍵 #F1F3F4＋
  藍色強調），叫車費切換比照 `.fare-toggle`（開＝#E8F0FE 底藍字藍框、關＝灰底灰字），現金綠 #34A853／
  刷卡藍 #1A73E8。加 `night = isNight()`（讀 `Configuration.UI_MODE_NIGHT_MASK`，buildView 時擷取）＋
  `col(light,dark)` 選色，系統深色時卡片/鍵/切換鈕自動變深（卡 #1E1E1E、鍵 #2A2A2A、on #1E3A5F/#8AB4F8）。
  **只改原生 Java、web 完全沒動 → 不升 web 版號**（升了只會讓 web 使用者白換 SW 快取）；**需重編 Android app 才生效**。
  預覽圖 scratchpad `float-preview-theme.png`（淺/深各一）。
  **v277 記帳者標題置頂（手機版全螢幕）**：手機版 `#bk-sheet` 全螢幕時「記帳者」標題上方留一大塊白
  （安全區在 sheet padding-top 上、標題列自己又有 padding → 標題被推很低）。修法：安全區改成**只放在
  標題列 `padding-top:calc(env(safe-area-inset-top)+6px)`（單一來源）**、`#bk-sheet` 拿掉 padding-top，
  標題就貼到動態島下方＝跟 `#top-bar` 日期同高、上方不留白。
  **v282 記帳者每日日期加當日總結**：日標題（`renderDriver` 日群組）在原本「N 趟」下方加第二行
  `.dg-sum`：現金／刷卡／抽成／叫車 + 靠右 `總計 NT$ X`（**總計＝現金＋刷卡−抽成−叫車**）。純函式
  `_daySummary(trips,commissions)` 回 `{cash,card,comm,disp,total}`（commissions 覆蓋行程自帶、現金/刷卡
  依 paymentMethod 分流）供測試。CSS `.dg-sum`（flex-basis:100% 換行、hairline 上邊界、tabular-nums）。
  `bktaxi.js` 加 3 項（現金250/刷卡275/總計485、純函式）共 51 項全過零 pageerror。
- **底部 sheet 可拖曳展開＋總計恆置頂（v278）** `js/sheet-drag.js`（MaptripSheetDrag）：今日行程/歷史 sheet
  維持「底部彈出」，但拖把手/標題列**往上拉→展開接近全螢幕**（class `.sheet-expanded`，max-height
  `calc(100dvh−env(safe-area-inset-top)−6px)`、圓角收掉）、**往下拉→收回預設 70vh、再往下就關閉**。
  只綁 `.sheet-handle`＋`.sheet-header`（標題列按鈕不觸發），拖曳中用 inline max-height 即時跟手。
  **關鍵坑**：`onEnd` 別用 `getBoundingClientRect` 決策（會撞上 `max-height 0.2s` transition 的時間差、量到
  舊高度）→ 改用「拖到的目標高 `lastH`」決策（`moved` 判定只是點一下）。`.day-summary` 加 `position:sticky;top:0`
  ＝下方清單捲動時總計固定最上。app.js `wire(trip-sheet,closeSheet)`＋`wire(history-sheet,closeHistory)`，
  開 sheet 時 `reset()` 回預設高度。測試 `sheetdrag.js` 9 項（sticky/展開/收回/關閉/reset/按鈕不誤觸）全過。
  **v279 推廣到所有底部 sheet**：`.sheet-expanded` 由 `#trip/#history` 專屬改**通用 class**（`!important`），
  收支報表（`finance.js` open 時 `wire(finance-sheet,close)`）、批次抽成（`app.js openCommissionBatch` 時
  `wire(commission-sheet,closeCommissionBatch)`）都接上同一支拖曳邏輯；兩者 CSS 補 `transition:max-height .2s`。
  拖曳本來就即時跟手（onMove 逐幀寫 inline max-height）。測試 `sheetdrag.js` 擴到 11 項（通用 class/收支可 wire）全過。
  **v280 iOS 拖不動修復（血淚）**：使用者回報「今日/歷史往上拖沒反應」。根因＝把手/標題列**沒設
  `touch-action:none`**，iOS WKWebView 把垂直拖曳當「捲動」先接走，JS 的 touchmove 拿不到 → 拖不動。
  修法：`sheet-drag.js wire` 對每個 grab（把手＋標題列）設 `g.style.touchAction='none'`。測試加 2 項（13 項全過）。
  ※ 之前桌面 Playwright 用 mouse 測（不受 touch-action 影響）所以沒抓到——iOS 專屬坑。
  **v281 上拉仍失敗→改 Pointer Events（血淚二）**：v280 只加 touch-action:none 仍拖不動。根因：觸控目標常落在
  標題列子元素（title span），touch-action 不繼承；且 touchmove 捕捉在 iOS 上不穩。改用 **Pointer Events +
  `setPointerCapture`**（pointerdown/move/up/cancel，拖曳中把 pointermove 全導回 grab，子元素也不影響），
  CSS 對 `.sheet-handle/.sheet-header/其子元素/.cb-header` 都設 `touch-action:none`，把手加大點擊區
  （padding 8px、content-box）。展開門檻放寬 0.78→0.72。測試改 dispatch PointerEvent，13 項全過。
  **v283 上拉仍失敗→回到 touch 事件但 `{passive:false}`（血淚三，真正根因）**：v280/v281 都沒解決。
  **真正根因**：iOS 上 `touchmove` 監聽若是**被動（passive，addEventListener 預設）**，`preventDefault()`
  會被忽略 → WKWebView 把垂直拖曳改判成「捲頁」、之後 touchmove 就不再送達 JS＝完全拖不動；v281 改
  Pointer Events 又踩到 WKWebView「pointerdown 內 setPointerCapture 會壓掉 pointermove」的 bug（桌面
  Playwright 測不出來）。**正解**：`sheet-drag.js` 依 `IS_TOUCH`（`'ontouchstart' in window` 或
  `maxTouchPoints>0`）分流——**觸控裝置一律用 touch 事件，且 `touchmove` 明確 `{passive:false}` + 首次移動就
  `preventDefault()`**；iOS 一次手勢的 touchmove/touchend 全回到 touchstart 的元素，故綁把手即攔整段、
  不需 pointer capture。桌面（滑鼠）才走 Pointer Events。另接黑盒子 `__mtLog`（sheetdrag:start/firstmove/end），
  真機再失敗可用數據判讀。`.cb-header`（批次抽成）也納入拖曳把手。測試 `sheetdrag.js` 拆兩 context（桌面
  pointer + 觸控 touch，觸控段驗 `touchmove.defaultPrevented===true`＝passive:false 真的生效）共 21 項全過零 pageerror。
  **v284 內容連動展開/收折（巢狀捲動，iOS 地圖式）**：v283 拖得動後，使用者要「滑動內容時 sheet 也一起
  往上滑（展開）、捲到內容頂端再往下滑才收折」。`sheet-drag.js` 觸控事件改綁**整張 sheet**（把手/標題/內容都能起手），
  每次觸控由**第一個明顯方向 + 內容 scrollTop** 決定這段是「動 sheet」還是「原生捲動」：往上滑未展開→展開、
  已展開→內容捲動；往下滑內容在頂端→收折/關閉、不在頂端→先原生捲回頂端（＝「回到頂端才收折」）。`scrollableFrom`
  往上找可捲容器、`isExpanded` 判態；**移除 onEnd 的「點一下就 reset」**（否則捲動手勢 moved=false 會誤收展開態，血淚）。
  桌面（滑鼠）仍只綁把手/標題列走 Pointer Events。收支/批次抽成 sheet 同步受惠。測試 `sheetdrag.js` 觸控段擴為 6 情境
  （內容上滑展開/已展開上滑交給捲動/未到頂下滑不收/到頂下滑收回/預設到頂大力下滑關閉/把手回歸）共 26 項全過零 pageerror。
  **v285 三調（依真機回饋）**：①**閃/抖修掉**——根因＝`onStart` 對**每個**手勢（含純捲動）都關 transition/animation，
  且拖曳中 `.sheet-expanded`（直角）↔預設（圓角）切換無過渡＝圓角瞬變「閃一下」。改：`onStart` **完全不碰**
  sheet 樣式；**只在確定要動 sheet（mode 決定為 'sheet'）時**才設 `transition:'border-radius .15s ease'`（max-height
  不列＝跟手即時、border-radius 平滑不閃）；純捲動手勢從頭到尾不動 sheet。②**頂端別再偵測上滑**——已展開往上一律
  走 scroll 交給原生捲動（本來就是，配合①後不再有殘影）。③**收合門檻改「下拉低於半螢幕就關」**——`onEnd` 由固定
  `lastH<160` 改 `lastH < 0.5*innerHeight`；④**把手改回細細一條**——移除 v281 為放大點擊區加的
  `padding/height:20px/background-clip`（v284 起整張 sheet 都能起手，把手不必再放大），回原本 4px。CSS 對
  `#trip/#history/#commission/#finance-sheet` 的 transition 補 `border-radius .2s`（snap 時圓角也平滑）。
  測試 `sheetdrag.js` 27 項（新增把手 4px、下拉半螢幕才關）全過零 pageerror。
  **v286 同步跟手＋徹底不閃（血淚，真正的閃源）**：v285 仍「內容拖不同步 + 放手閃一下」。**真正的閃源**＝
  `sheet` 有 CSS `animation:slideUp .25s`（開啟進場），拖曳結束 `onEnd` 把 `sheet.style.animation` 還原成 `''`
  →animation-name 從 `none` 變回 `slideUp`＝**瀏覽器重播進場動畫**（整片從螢幕外滑上來）＝那個「閃一下」，
  也讓整段拖曳感覺被「甩」一下＝不同步。修法：①**拖曳全程完全不碰 `animation`**（進場動畫只在開啟播一次、
  永不重播）；②**決定要動 sheet 當下 rebase**（`startY=y; startH=現高`）→ max-height 與手指 **1:1、起步不跳＝同步滑動**，
  且 max-height 不列進 transition（只留 border-radius .15s，圓角平滑）。決策門檻 6→4。測試 `sheetdrag.js` 28 項
  （新增「拖曳全程 inline animation 維持空＝不重播 slideUp」）全過零 pageerror。
  **v1.1.417 每趟清單篩選（付款方式＋日期）**：司機檢視每趟清單上方加篩選列「全部／現金／刷卡」chip＋日期下拉
  （只列當月有載客趟的日子，「全部日期」＝整月）。狀態 `_payF`/`_dayF`（換月重設日期、回首頁全重設）；篩選中顯示
  合計條 `#bk-fsum`（N 趟／車資含 fareOverride／抽成（現金不計）／叫車＋「清除篩選」），當日總結跟著篩選；
  **上方淨利卡／月報表／匯出維持整月不受篩選**。純函式 `_filterTrips/_filterSum` 供測試。
  **v1.1.418 加「叫車」篩選**：`_dispF` 開關 chip，可與現金/刷卡疊加（只留叫車費>0 的趟，commissions.dispatch 覆蓋優先）。
  `_filterTrips(trips,pay,disp,commissions)`；**坑**：`_filterSum` 參數曾與區域變數 `disp` 同名被遮蔽（已改 `dispOnly`）。
  測試 `bkfilter.js` 26 項全過零 pageerror。
  **v1.1.426 記帳者可改付款方式＋車資**：每趟 inline 編輯列加「付款（現金/刷卡）＋車資」。GPS 趟需司機開「允許記帳者修改
  車資與付款方式」（`allowFareEdit`，沿用既有開關＋既有規則，**Firestore 規則不用改**），寫 `commissions.payOverride/fareOverride`
  （**只在有改動時才帶**，沒改＝不觸發規則授權條件）；手動補登趟（記帳者自己的）一律可改、直接 `writeManualTrip` 同 id 覆寫。
  新純函式 `_resolve(days,commissions)` 在記帳者端先套 override（不改原物件、標 `_fareEd/_payEd`），清單/當日總結/淨利卡/月報表/
  篩選/匯出/Sheets 上傳全用改後值（否則司機開 App 前，改成刷卡的那趟小計仍算在現金）。改成現金→抽成強制 0、下拉即時鎖抽成欄。
  司機端 `applyCommission` 本來就會套 payOverride。測試 `bkpayedit.js` 23 項（舊版重現失敗）全過零 pageerror。
  **v1.1.427 未授權時顯示提示**：使用者回報「看不到編輯」＝司機沒開開關時車資/付款欄整個藏起來、沒任何說明。編輯列加
  `#bk-lockhint`（🔒 請司機在「🧾 記帳者」面板→「授權我的記帳者」開「允許記帳者修改車資與付款方式」，再返回重新點進司機——
  `allowFareEdit` 只在 loadDriver 讀一次）。`bkpayedit.js` 25 項全過。
  **v1.1.428 開關在記帳者端從沒生效（血淚，v328 起）**：使用者司機帳號已開開關、記帳者仍顯示🔒。根因＝Firestore 規則
  `meta/{doc}` 只讓記帳者讀 `profile`，`readDriverData` 讀 `meta/access` 被 permission-denied、又被 `soft()` 靜默吞掉
  → `allowFareEdit` 永遠 false。修法（**不改規則**）：`setAllowFareEdit` 同時鏡像 `profile.allowFareEdit`；司機端
  `processInviteClaims`（登入 1.5s 後＋開記帳者面板）呼叫 `_mirrorFareFlag` 補寫舊資料；記帳者用純函式
  `_fareFlag(profile,access)`（讀得到 access 以它為準、否則看 profile）。寫入授權仍由規則用 `get(access)` 把關，
  profile 只有司機本人可寫＝記帳者無法偽造。測試 `fareflag.js` 9 項（假 Firestore 照真規則：重現/補寫/關閉同步/
  偽造被拒；舊版重現失敗）。
  **v1.1.439 記帳者看得到小費**：小費（`t.tip/tipMethod`）原本已算進記帳者當日現金/刷卡小計與淨利，但畫面沒任何地方標出
  「小費」→ 使用者以為記帳者看不到。改：每趟車資下方小標 `_tipTag`（「+小費 50 現/刷」）、當日總結 `_daySummary` 回 `tip`
  並顯示「小費 X」（**已含在現金/刷卡內，只是標示、不重複加**）、篩選小計 `_filterSum` 加 `tip`、Excel 明細 `TRIP_HEAD`
  在「車資」後加「小費」欄（月彙總營收本來就含小費）。記帳者**只能看、不能改小費**（若要改需新 override 欄位＋規則把關）。
  測試 `bktip.js` 10 項（舊版重現 5 失敗）＋`bkpayedit.js` 回歸 8 項全過。
  **v1.1.419 修 `.bk-` 撞名漏到預約面板（血淚）**：記帳者樣式是動態注入的全域 `<style id=bk-css>`，其中
  `.bk-copy/.bk-sec/.bk-card/.bk-chip(s)/.bk-empty/.bk-mini/.bk-note` 與預約（booking.js）同名 → **開過一次記帳者面板後**，
  預約卡「複製訊息」被 `.bk-copy{width:100%}` 撐滿、「標記已確認/直接完成」被擠出畫面、`.bk-sec` margin 讓按鈕列歪（使用者截圖回報）。
  修法：`_scopeCss` 把撞名 class（含 `.bk-filter`，保住 `.bk-filter .bk-chip` 覆蓋）限縮到 `:is(#bk-sheet,#bk-home,#bk-home-body)`。
  **之後在記帳者新增樣式若用到預約也有的 class，要加進 `_scopeCss` 清單**。測試 `bkcollide.js` 5 項（舊版重現 3 失敗→新版全過）。
  **v266：記帳者讀不到司機資料**——renderDriver 改顯示真正的 Firestore 錯誤碼（permission-denied 等）＋
  指出兩大主因（①司機沒開一次 App 完成授權；②規則沒部署）。**幾乎確定是 Firestore 規則未部署/未允許
  記帳者讀取**（程式鏈已驗證正確）。連 processInviteClaims 的 invites 查詢、readDriverData 的 days 讀取
  都靠規則放行——規則沒到位，整條授權+讀取都會 permission-denied
- **預約雲端同步（v1.1.416 備份；v1.1.420 修「刪不掉／新增後更新就不見」，血淚）** `sync.js` bookings 區：
  ①**Firestore 不收 undefined**：新預約座標未查到時是 `{text, lat: undefined, lng: undefined}` → `set()` 直接 throw
  （已用 firebase 10.12.2 SDK 實測），被 catch 靜默吞掉＝**新預約從來沒上雲**；規則部署後雲端快照可讀，一來就把本機蓋掉
  ＝「新增後更新就不見」。修法 `_cleanBk`（JSON 往返剝 undefined）後再寫，並先 upsert 進本帳號備份 `mt_bk_bak_<uid>`。
  ②**v416 備份把刪掉的救回來**：快照＝雲端∪備份，刪除後備份仍有 → 每次快照復活＋回寫雲端＝刪不掉。修法：`deleteBooking`
  同步移除備份；新增 `mt_bk_seen_<uid>`（上次**伺服器**快照的 id）→ `_mergeBk(cloud, local∪bak, seen, fromServer)`：
  本機有雲端無且**沒上過雲**＝補寫；**上過雲但伺服器快照沒了**＝已刪（本機或別台）→ 丟掉不復活；離線快取快照（fromCache）
  先保留不補寫。併入時也包含 `MaptripBooking.all()`（登出時新增的也不丟）。測試 `bksync.js` 16 項（假 Firestore 同 SDK 驗證
  undefined、跨重載/跨裝置共用 store；舊版重現 8 項失敗→新版全過）。
- **預約「＋ 新增預約」浮動鈕位置（v1.1.421）** `css/style.css .bk-fab-add`：使用者嫌太靠右下（壓在 iPhone 回主頁 bar 上）→ `right:24px`、
  `bottom:max(22px, calc(env(safe-area-inset-bottom)+6px))`（iPhone≈40px）。
- **預約地圖卡按鈕排版（v1.1.424）** `booking.js _mapCardHtml/_recCardHtml`：使用者要求①**開始前**（紅卡）改成跟開始後同一套排版＝
  底部一列「📞 撥號／🧭 導航／▶ 開始」（移除右上角小圖示與整列「開始行程」，按鈕都 stopPropagation 不誤開清單）；②**開始後**（藍卡）
  **拿掉撥號**，只留導航＋已抵達，寬度**嚴格 1:3**（`.bkm-card.rec .bkm-rbtn{flex:0 0 calc((100% - 8px)/4)}`；用 flex 比例的話 padding
  會另外加上去變 1:2.7）。另修：地圖卡快取簽章加 `updatedAt`（編輯電話/地址後立刻重畫）。測試 `bkmcard.js` 12 項。
- **預約 App 內提醒 toast（v1.1.425 修「1440 分後有預約」）** `booking.js _tickReminders/_dueReminders/_alertText`：
  ①文字原本用提醒設定的提前量 `lead`（「1天前」＝1440）而非實際剩餘 → 改 `_alertText` 依實際剩餘（N 分後／H 小時 M 分後／即將）；
  ②接近上車才新增時「1天前」「1小時前」同時到期 → `_dueReminders` 每筆只回一個（lead 最小）＋`keys` 全標已提醒；
  ③`_alerted` 原本只在記憶體 → 冷啟動 reload 每次重跳 → 存 localStorage `maptrip_bk_alerted`（只留現存預約）。
  **注意**：`_reminderText` 是「複製訊息」給客人的文字（別撞名）。原生通知 booking-notify.js 只排未來、準點觸發，`_leadSuffix` 正確不需改。
  測試 `bkremind.js` 6（舊版重現 4 失敗）、複製訊息逐字相同、`bkmcard.js` 12。
- **預約地圖卡回前景即時重算（v1.1.435）** `booking.js init`：使用者「App 開著、不重新整理預約卡不會自己跳出來」。桌面假時鐘實測
  計時器邏輯正常（30 分內自己出現）；真因＝**iOS App 進背景（螢幕鎖定/切 LINE、導航）暫停 JS 計時器**，回前景後要等被暫停的
  計時器才重算。修法：`visibilitychange/focus/pageshow` 回前景立刻 `_tickReminders()`（`_resumeWired` 只綁一次）；間隔 30s→15s；
  黑盒子記 `booking:resume`、`booking:onmap show:<ids>|blocked|hide`（只在變化時記）。測試 `bkclock.js` 6（模擬背景：牆鐘跳 29 分、
  計時器未跑→回前景；舊版重現 2 失敗）。
- **搜尋連線失敗診斷（v1.1.436）** 使用者回報「搜尋連不上伺服器」。程式自 v399 未變、SW 不攔 Overpass → 判定外部伺服器
  （Overpass 4 鏡像全掛/限流）。沙箱網路政策擋 Overpass/Nominatim、無法實連。修：`nearby.js fetchOverpass` 黑盒子記
  `nearby:ok <host> <ms>`／`nearby:fail <host>:http429|http504|timeout|net|json …`（逐台原因）；`addr-search.js geocode`
  連線失敗回 null 記 `addr:fail <why>`，toast 改「地址服務暫時無法連線」（原本誤報「找不到「X」」）。注意 `oneway.js`
  （單行道開著時每移動 300m 對 4 鏡像各打一次）與 `hotspots.js` 共用同一批 Overpass，可能吃掉 per-IP 限額（429）。
  測試 `searchdiag.js` 9 項。詳見 `docs/搜尋-功能與交接.md`
- **預約地圖卡：遮蓋面板關閉立刻回來（v1.1.438）** `booking.js close/closeForm/_watchBlockers`：使用者「預約即將到來時地圖頁下方
  預約方塊不見了」。完整 App 實跑（index.html＋全模組）重現：開預約清單/表單/今日行程/收支/找客熱區時卡片依設計藏起來，但**關掉後沒人
  叫它回來**，要等下一次 15 秒定時檢查（iOS 還可能更晚）。修法：自家 `close()/closeForm()` 直接 `_updateOnMap()`；外部遮蓋元素
  （solo-bar/day-preview-bar/hs-panel/sheet-overlay）用 MutationObserver **只盯這幾個元素的 style**（不盯整棵 DOM 免地圖動畫狂觸發），
  hs-panel 用到才建立 → 另盯 body 直接子節點（非子樹）出現就掛上。**新增遮蓋面板時**：用 sheet-overlay 的自動涵蓋；否則加進
  `EXT_BLOCKERS`＋`_onMapBlocked`。測試 `fullapp-onmap.js` 6 項（完整 App、clock、舊版重現 5 失敗）。
- **歷史行程**：月/日收合清單、日預覽（白底黑線＋編號）、回放、刪除、休息時間設定
- **回放**：今日或歷史日，鏡頭跟隨、速度調整；回放中所有自動運鏡讓路
- **截圖**：單趟/全日，含日期時間、金額、「其他」顯示備註；分享／儲存合一
  - **單趟截圖顯示出發/目的地區名（v1.1.391；v1.1.392 改貼在起迄點旁）** `screenshot.js`：`captureSingleTripScreenshot`
    反向地理編碼查出發/目的地區名，**直接貼在地圖上的起點與迄點旁邊**（使用者要求：不要頂端一條膠囊，要區名直接出現在
    出發點和結束點旁）。起點畫**綠色**圓點＋綠字膠囊、迄點畫**紅色**圓點＋紅字膠囊（路線仍藍色）。`_drawPointLabel(c,px,py,
    text,dotColor,rX,rY,rW,rH)` 純繪製：預設貼點的右上，右邊放不下就翻左、上方放不下就翻下、一律夾在地圖框內不溢出。
    與圖磚載入並行、畫完路線後貼標籤（`sPix/ePix` 起迄畫布座標）。查不到該端就不畫該標。
    v391 曾用頂端置中膠囊 `_drawMapCaption`（已棄用、函式移除）。
    - **地標優先（v1.1.429 加入；v1.1.430 收斂成「只機場」）**：原 `_districtOf` 只取行政區（Nominatim reverse
      `zoom=14`）→ 升級成 `_placeOf`：reverse **`zoom=18`**（建物/設施級），先用純函式 `_placeFromAddress(address)`
      掃「地標類鍵」`_LANDMARK_KEYS`，抓得到就用設施名、抓不到退回行政區
      （`city_district/suburb/town/village/neighbourhood/quarter/district/county/city`）。
      **v1.1.430：使用者「只要機場，其他不用」→ `_LANDMARK_KEYS=['aeroway']`**（v429 原含 railway/tourism/
      amenity/shop… 已移除）。即車站/醫院/校園/百貨一律顯示行政區，只有點落在**機場範圍內**才顯示機場名。
      reverse address 的 `aeroway`＝「包住該點」的機場命名區（不是附近無關 POI，故不誤標）。
      快取 **`maptrip_placecache`**（key＝座標小數 **4 位≈11m**；空字串也快取）；舊 `maptrip_distcache` 無人用（不刪）。
      `_placeFromAddress` 匯出於 `MaptripShot` 供測試。**限制**：只認「點落在機場範圍內」，點在機場外數十公尺仍顯示區名。
      要擴充其他地標只需加回 `_LANDMARK_KEYS` 的鍵。
    驗證：`placename.js` 13 項純函式（**機場唯一地標**、車站/觀光/校園/百貨改退回區、無地標退區、null/非字串防禦）全過；
    Playwright 實算單趟卡（預置 placecache）迄點「臺灣桃園國際機場」紅標、起點「八里區」綠標位置正確、零 pageerror。
- **月結截圖（v1.1.349，v1.1.350 修數字）** `screenshot.js` `captureMonthScreenshot(ym, stats)`：歷史「每月」標題列
  加「📷 月結」鈕。畫當月所有載客路線（單色半透明疊加＝跑車熱度感、趟數多不編號）＋右上角「XXXX年X月」＋當月總金額
  （hero 綠字）＋三欄總工時/出車天數/平均時薪＋底部趟數·里程。重用截圖引擎的 canvas 工具＋預覽/分享基礎設施。
  **數字必須＝歷史列表（血淚）**：v349 初版走 `MaptripFinance.revenueOfMonth`，但當下 `window.MaptripFinance` 偶為 falsy →
  走 fallback（工時寫死 0、沒併手動趟）→ 使用者回報「工時 0、金額少 2 趟」。v350 改由 **`app.js captureMonthShot(ym)` 用與
  歷史「每月」標題列逐字相同的算法**（同 merged 含手動趟 + `MaptripUtil._fareStats` 總計含小費 + 每日 `workMs` + `_workDaysCount`）
  算好 stats 傳入，`captureMonthScreenshot(ym, stats)` 優先用 stats（沒帶才退回 revenueOfMonth 再退粗估）→ 月結＝列表，
  時薪＝總計/工時。`_monthWorkDays` 純函式僅 fallback 用。
- **台灣道路標誌**：gl-compat 內建（國道梅花、省道盾、縣道、快速道路），
  校準工具 `MaptripTwShields.sample`
- **App 內路線預覽（v1.1.486，使用者要「在 MapTrip 也看得到導航」）** `js/route-guide.js`（MaptripRoute）：按導航（`nav.js` 地圖點位/搜尋地址/附近、
  `booking.js navigate` 預約卡）照常跳 Google/Apple，同時 OSRM `/route`（steps+annotations，免金鑰）畫藍線＋🏁，上方橫幅（safe+90px，在衛星/單行道鈕下方）
  顯示下一個轉彎（中文指示 `instruction()`，距離）＋剩餘公里/分鐘/預計到達。nav 選單多「只在 MapTrip 看路線」（不跳外部）。每 2 秒讀 `__mtLive.pos`
  （**不碰 onGpsUpdate 熱路徑**），走過的線會修掉；偏離 >60m 連 3 次→重算（≥20 秒間隔）；到達 60m 內收掉；點橫幅＝看整條、✕＝結束；
  `mt_route_guide` 存 3 小時，WKWebView 被砍重開會接回。預約只有地址文字→`MaptripAddr.geocode`；行程中（已上車）跳過上車點。
  **限制**：OSRM 無路況，時間/路線可能與 Google 不同；背景時 JS 暫停不更新（回前景立即更新）。無語音。黑盒子 `route:start/ok/reroute/fail/arrive`。
  測試 scratchpad `test.js`（標準）＋`testgl.js`（向量）各 21/22 項全過零 pageerror。
- **導航三項（v1.1.488，基於 gh-pages v486；v487 貼上地址帶路在另一分支未上線）**：①`autonav.js openPicker` 開始後選單加「🔍 搜尋地址並導航」→
  `MaptripAddr.open({nav:true})`（按鈕變「導航」，查到直接開 `MaptripNav`、不放紅標）；`nav.js open(...,query)` 帶輸入文字，Google/Apple 用文字導航（門牌準）。
  ②導航中 `route-guide.js _hideSaved` 呼叫 app.js `showTodayLayers(false)` 隱藏今日已存路線（每 tick 檢查；歷史檢視中不碰），結束還原；錄製中的線不在 today pane，不受影響。
  ③**導航外觀**：向量地圖自動開 3D（`MaptripTilt.setEnabled(true)`，`mt_route_tilt` 記「是導航開的」，結束才關回；使用者本來就開 3D 不動）。
  ④橫幅左右滑看後面的轉彎（`peek`，灰底＋圓點，12 秒自動回到下一個轉彎；滑動後的 click 不觸發看全程）。測試 scratchpad `nav3.js`（std 13／gl 16）＋ test/testgl 回歸。
- **導航三項續（v1.1.489）**：①靠近路口放平、直線 3D：`route-guide.js turnFlat`（下一個轉彎 ≤150m 放平、>250m 回 3D，遲滯）→ `MaptripTilt.setNavPitch(0|null)`（暫時角度、不存設定，歷史檢視仍平面）。
  ②橫幅「✓ 完成行程」（錄製中才顯示）＝`MaptripRecorder.endTrip()` 走原車資對話框；`recorder.finalizeSavedTrip` 存好車資呼叫 `MaptripRoute.onTripSaved` → 結束導航（3D/已存路線還原）。
  ③左滑看後面的轉彎時地圖移到該路口（暫停跟隨、平面、zoom≥17），滑回／12 秒自動回去＝恢復跟隨。測試 scratchpad `nav4.js`（std 11／gl 17）＋ test/testgl/nav3 回歸。門檻待使用者實測後調。
- **搜尋地址強化（v1.1.490，使用者「連捷運站都找不到、打字要跳建議」）** `addr-search.js`＋`stations-data.js`（508 站：台鐵/北捷/機捷/新北捷運/高捷/中捷/高雄輕軌取自 TDX，高鐵 12 站手填）。
  實測 Nominatim：「景美站」查無（OSM 站名無「站」）、門牌幾乎全查無、台/臺寫法會漏。改：打字即時建議＝**只查本機**（最近搜尋 `mt_addr_hist`＋車站表；Nominatim 規範禁止打字自動完成）；
  按搜尋＝`_variants`（原文→台臺互換→去站名尾巴→去門牌留路段＝標「約略位置」）依序打 Nominatim（間隔 1.1s）＋Overpass 名稱搜尋 20km 內店家（有門牌時跳過），列表讓使用者點；
  永遠附「交給 Google」一列（有門牌時排第一）。選到後 Google 用完整文字（車站用「捷運X站」）導航、MapTrip 用座標畫路線。`geocode()`（預約也用）先查車站表再多寫法。
  測試 scratchpad `addr.js`（std/gl 各 13）＋`/tmp/st/u.js` 純函式 11。**門牌精準座標**需 TGOS/TDX 地理編碼（Worker 加白名單），未做。
- **藍點平滑移動（v1.1.485，顯示與紀錄分開）** `js/dot-glide.js`（MaptripDotGlide）：原本藍點每筆 GPS 瞬移＋地圖另跑 0.5 秒 panTo，
  兩套節奏不同步、GL 版朝車頭 setBearing（jumpTo）還會中斷 easeTo → 卡卡。改單一 rAF（≤30fps）：藍點在兩筆 GPS 間線性滑過去（時長＝實際定位間隔夾 400~1500ms），
  跟隨中每幀 `panTo(animate:false)` 貼著藍點；精度圈由 `_glideFrame` 跟顯示位置（3m 門檻不變）。護欄：目標離跟隨錨點 <3m 不動地圖（紅燈怠速靜止）、
  >300m 或背景直接跳。**只動顯示**：行程座標/currentPos 仍是真實定位。測試 scratchpad `g.js`（標準/向量：每 100ms 位移 10m→≈1m、藍點與地圖中心差 10~60m→≤1.3m、停等地圖 0 移動）。
- **地圖朝車頭**：預設開；羅盤（靜止）＋GPS 方向（行駛）雙來源
  - **方向光束來源仲裁（v1.1.481）** `orient.js courseFromFix/compassAllowed`：使用者回報「面朝方向和走的方向不一樣」＝停車瞬間換羅盤
    （手機架/磁吸架/車殼讓羅盤偏幾十度）。現行：移動 >1.5 m/s 用 GPS heading，沒給就用軌跡方位（距參考點 ≥8m）；停下**沿用最後行進方向**，
    連續停 ≥60 秒（`COMPASS_AFTER_MS`）或開 App 後還沒動過才交給羅盤（光束與朝車頭旋轉同規則）。測試 scratchpad `orient t.js` 9 項。
- **3D 傾斜視角（v1.1.476，使用者選「長按指北針」）** `js/tilt3d.js`（MaptripTilt）：右下角定位＋指北針合併鈕**長按 0.55 秒**
  切換平面⇄3D（pitch 50°），單擊/雙擊原行為不動（window 捕獲階段攔下長按放手後的 click；長按中手指移動>10px 取消）。
  鈕右上角小字「3D」標記；設定存 `maptrip_tilt3d`（預設關）。**只限向量地圖**（標準地圖長按只 toast 提示）。
  **歷史檢視一律平面**：`openSoloTrip/previewDay/openReplay/replayDay` 開頭 `flat()`（在 fitBounds 前先放平，免打斷 fit 動畫），
  `exitSoloMode/exitDayPreview/closeReplay` 結尾 `sync()`（延後一拍依 `inBrowsingMode()` 判斷）。切換動畫會被跟隨 panTo／
  朝車頭 setBearing 中止 → 700ms 後補正 `setPitch`。
  **雙指上下滑調角度（v1.1.483，使用者要求「像 Google 地圖」）**：3D 開＋非歷史檢視時啟用 MapLibre 內建 `touchPitch`（`updateGesture`），
  平面模式/歷史檢視關（flat() 強制關）。touchPitch 啟動時 MapLibre handler_manager 擋住同時的 touchPan，捏合/旋轉不誤判。
  使用者手勢 `pitchend`（有 originalEvent）存 `maptrip_tilt3d_pitch`（0–60），之後開 3D／離開歷史檢視回到該角度；存值 <10 時重開 3D 改回 50。
  驗證：MapLibre 4.7.1 本機頁＋CDP 真雙指觸控：2D 上下滑只平移、3D 上下滑 0↔60 且中心不動、捏合只縮放、旋轉只轉、預覽中不傾斜、重開記住角度。未加 padding（getCenter 仍＝畫面中央，放標記正確）。
  測試 scratchpad `tilt.js` 27 項（CDP 真觸控長按/短按/滑開取消、預覽/回放平面、重開還原、標準地圖提示）全過零 pageerror。
  **第二版待做（使用者已同意方向）**：單趟預覽/回放「⛰ 3D」鈕開地形（AWS terrarium raster-dem＋setTerrain，記錄中不開），不做 3D 建築。
- **電腦版記帳者模式（v264；v266 更名，原叫「檢視台版」）** `js/desktop-mode.js`（MaptripDesktop）：電腦（瀏覽器）當「記帳者＋回放
  檢視台」，藏掉並停用 GPS/記錄相關（開始記錄、找客熱區、定位、指北針、GPS 標記、底部列、
  選單今日/找客熱區），保留記帳者/回放/歷史/雲端同步/收支。**判定＝手動切換鈕**（選單「切換
  檢視台版/司機版」，data-menu=reviewtoggle，旗標 `maptrip_review` 記在裝置）；**原生 App 永遠司機版**
  （apply 直接 return、不顯示切換鈕）。附帶修好「選單只綁 touch、電腦滑鼠點不動」——app.js 抽出
  `window._dispatchMenu`（touch＋滑鼠共用、400ms 防重派發），模組在瀏覽器補選單 click。boot 依
  `isReview()` 跳過 startGpsWatch。自檢 19 項全過（原生 no-op／瀏覽器 wire＋toggle／review 藏 GPS）
- **GPS 高度黑盒子（v262，橋上/橋下量測第一步）** `js/altlog.js`：外掛回傳的 `altitude`/
  `altitudeAccuracy` 之前被丟棄，現在收進獨立 localStorage ring `mt_altlog`（cap 2000），
  **不塞進行程座標**（不影響貼路/壓實/同步）。版本號連點 3 下開黑盒子→「📈 高度診斷」看
  高度曲線＋±精度帶＋統計，可「複製數據」貼回判讀。目的：先量真實資料，判斷 GPS 垂直精度
  （常 ±10-30m）能否分辨高架的 5-15m 高差；若不行再考慮氣壓計原生外掛。`MaptripAlt.record/
  report/copyText/draw/showPanel`，自檢 16 項全過

## 穩定性機制（血淚史，勿隨意刪除）

背景：WKWebView 網頁行程會被 iOS 因記憶體壓力砍掉（司機同時跑導航 App 時最兇），
歷經 v223–v239 多輪修復。**發燙三元兇已修**：羅盤 60Hz 抖動驅動旋轉動畫（節流+死區 2.5°/3°）、
紅燈怠速跟隨動畫（3m 移動門檻）、精度圈每秒重畫（3m/3m 門檻）。
**同步記憶體風暴已拆**：onSnapshot 只合併 `docChanges()` 變動的日子（首快照全量）。

- `index.html` 開頭腳本（順序重要）：
  1. `__mtLog` 黑盒子（mt_bootlog 環狀 80 筆：page navigate/reload、bg/fg、crash-restart、
     boot ok、watchdog、safeReload）。**檢視器：歷史行程底部版本號連點 3 下**；5 下＝診斷模式
  2. `__mtSafeReload` 防迴圈重載（180 秒窗 >4 次 → reloadloop → 停止＋轉標準）
  3. 開機看門狗：25 秒未 `__mtBooted` → safeReload
     - **前景看門狗（v1.1.359）**：冷啟動「還沒開完就切到背景」時，iOS 常暫停 JS／丟掉 `location.reload()`
       → 回前景卻卡在沒開機完成的頁（`startGpsWatch` 沒跑到＝GPS 從未啟動、永遠不動）。修法兩層：
       ①index.html `visibilitychange`→visible 後 **3 秒**仍未 `__mtBooted` 就 `__mtSafeReload`（比 25 秒快；
       背景時 setTimeout 暫停故只算前景時間）；②app.js `visibilitychange`（已開機時）呼叫
       `MaptripRecorder.ensureGpsWatch()`（冪等：`_watching` 已 true 就跳過，不疊加 watcher）。
       `startGpsWatch` 加 `_watching` 冪等旗標（web/native/sim 三路都設）。測試：native addWatcher 冪等 4 項。
  4. **崩潰偵測 v3（心跳式）**：app.js 每 5 秒寫 `mt_alive`；載入時「導覽型態=navigate
     且 mt_alive <45 秒」＝被系統砍掉 → `mt_crash` 30 分鐘窗累積 4 次 → crashloop → 標準 3 小時。
     （v2 靠 sessionStorage 消失判斷 → 被砍後 sessionStorage 常還在，25 次只抓到 3 次，勿走回頭路）
  5. **冷啟動自動 reload（App 殼限定，v244 恢復）**：使用者指定要的行為，
     reload 狀態下頂列 safe-area 必定正確；`__mtReloadPending` 讓 app.js 跳過拋棄頁
- **第三方函式庫自家託管（v1.1.491，血淚）**：leaflet/leaflet-rotate/maplibre-gl/Firebase compat 放 `vendor/<套件@版本>/`，
  index.html 一律先載自家副本、外部 CDN 只當備援。起因：2026-12-14 unpkg「連得上但不回應」→ `<head>` 的 leaflet.css 擋住繪製＝全白，
  onerror 不觸發，25 秒看門狗重載又卡＝無限重開（App 看似閃退、Safari 全白載入條卡住）。**不要再把阻塞型資源改回外部 CDN**；升級函式庫＝新增新版本資料夾。
- `sw.js`：導覽網路優先（no-store）＋4 秒逾時/離線退快取（隧道白屏救星）；
  自家 ?v= 資源與鎖定版本函式庫（leaflet/maplibre/openfreemap styles|sprites|fonts）快取優先；
  Google 圖磚與向量圖磚不攔截；快取名帶版本、activate 汰舊
- **離線開啟 Phase 1（v1.1.471，網頁端止血；根治在 Phase 2 原生）**：使用者要「沒網路也能開、連網補紀錄」。
  **根因**＝App 遠端載入（`server.url`）→ **冷開機+完全沒網路**時 WKWebView 連不到遠端主頁、SW 來不及接手第一個導覽 → 白畫面；
  這是「遠端載入」架構的先天限制，**純網頁端無法 100% 解**（已向使用者說明、採兩段式）。Phase 1 做了三件（讓「開得起來的離線情境」完整可用＋離線寫入會自動補）：
  ①`sw.js isLib` 加 **Firebase SDK（`www.gstatic.com/firebasejs/`）** 快取優先（原本沒快取 → 離線載不進；sync.js 本就防呆 `typeof firebase==='undefined'` 不會白畫面，但快取後離線 Firebase 完整可用）；
  ②`sw.js` 新增 `message` 處理 `{type:'mt-cache',urls}`（no-cors、cap 80、已快取跳過）→ `app.js precacheLoadedAssets()`（SW register 後、`controllerchange` 或延遲 2s）把 `performance.getEntriesByType('resource')` 裡的自家 ?v= 資源＋Firebase/地圖函式庫整批送去快取 ＝ **一次 online 載入後，當前版本全資源離線完整**（杜絕改版後 index 指向新 ?v= 但資源沒快取的破圖）；
  ③`sync.js` init `db.enablePersistence({synchronizeTabs:false}).catch()`＝Firestore 離線佇列（離線寫入排隊、連網自動補送；與既有「localStorage 備援＋開機合併」並存）。
  **資料面**：離線紀錄本就先存本機 TripStore（同 origin）＋localStorage 備份，sync onAuth/syncDays 連網自動推雲 → 只要 App 開得起來就會補上，不能換 origin（否則變孤島）。
  測試 `swoffline.js` 6 項（真實 sw.js：SW 接管、mt-cache 存入、離線取快取資源 200、**離線冷開新頁導覽 serve 到 index＝非白畫面**、未快取資源離線失敗對照）全過零 pageerror。
  **Phase 2 已實作（v1.1.495，見「架構」）；原說明：**：改「機身本地載入（固定 origin `capacitor://localhost`）＋背景 OTA 自我更新」—— 平常載入機身副本（離線一定開、資料一條龍），背景抓 gh-pages 最新版下次開機換上（保留免重打包）。需把完整 App 打包進 `www/`（目前只是轉圈 stub）＋原生 WKWebView 載入本地＋更新器。
- `js/gl-compat.js` GL 全路徑保險：maplibregl 缺失→默默 return（index 驗 `MAPTRIP_GL`
  未設就走標準）；WebGL 探測失敗→return；Map 建構 throw→記 jsfail＋safeReload；
  webglcontextlost 5 秒未復原→safeReload；3D 建築（fill-extrusion）隱藏省記憶體；
  pixelRatio≤2、maxTileCacheSize 24
- `js/app.js`：startApp 接住 boot() 例外（GL→jsfail+mt_glerr+safeReload；標準→照拋）；
  背景時卸 Google 圖磚（visibilitychange）；行程被砍自動接回（ACTIVE_KEY 暫存）
- `native/MainViewController.swift`：didBecomeActive 探測 JS 環境
  （typeof INDEX_VERSION），死了 webView.reload()——**背景被砍回來全白的原生解**。
  已寫好，**待使用者下次接 Xcode 重簽時換入生效**

## 測試環境（Playwright，沙箱）

- Chromium：`/opt/pw-browsers/chromium-1194/chrome-linux/chrome`；
  playwright 用全域 `NODE_PATH=/opt/node22/lib/node_modules`；
  node 指令都要 `env -u HTTPS_PROXY -u HTTP_PROXY -u https_proxy -u http_proxy`
- 本機伺服器：`python3 -m http.server 8123 --directory /home/user/Maptrip`
  （沙箱背景行程會死，跑測試前重啟）
- 外部網路全擋（npm registry 可用）：leaflet/leaflet-rotate/maplibre 從 npm 裝到
  scratchpad 後以 `page.route` 供應；OSRM/Firebase 用 mock route
- 既有測試（scratchpad，容器重啟會消失需重建）：`failsafe.js`（GL 故障保險 14 項）、
  `swtest.js`（SW 快取 6 項，自架可控 server 含 hang 模式）、`heatfix.js`（發燙/重繪計數）、
  `snaptest.js`（貼路降階/後備/假路線 10 項）、`memfix.js`（崩潰偵測）、`glhide.js`（圖層隱藏）
- 要點：測試 context 一律 `serviceWorkers:'block'`（SW 有專屬測試）；
  瀏覽器環境 GL 要明確 `maptrip_gl='1'`；`?test` 網址＝模擬 GPS；
  evaluate 內可直接取用 app.js 頂層 let/function

## 已知狀態與待辦

- OSRM 公開 `/match` 幾乎全被 TooBig 拒 → 依賴 `/route` 後備；長期可考慮自架 OSRM 或換服務
- 向量地圖英文字仍是 Noto Sans（全套系統字型需自架 glyphs）
- 記帳者模式跨帳號實測未完整驗證（規則已部署、邀請碼流程已上線）
- 導航（一鍵導航）功能討論過尚未做；建議升級付費 Apple Developer（US$99/年）
  換一年憑證＋TestFlight（已向使用者建議）
- 品牌：logo＝雙 X（`icons/logo.svg`，粉紅 #FF5E8A 字標）；介紹海報產生器在
  scratchpad `poster.html`（Noto Sans TC）

## 慣例

- **更新一律走模組化（使用者指定的核心規則）**：
  1. **新增功能** → 開一個新的 `window.MaptripXxx` 模組（`js/xxx.js`），不要把新邏輯堆回肥大的 app.js。
  2. **修改舊功能** → 先找到它**已經模組化出來的檔案**（見下方「已抽」清單），**在那個模組裡改**；
     不要改 app.js 的薄包裝（薄包裝只轉呼叫）。若該功能還沒模組化，優先「先抽成模組、再改」。
  3. **改完一定測**：跑對應的 Playwright 測試（模組回歸＋瀏覽器接線/行為），零 pageerror 才算完成，再部署。
- commit 訊息：英文標題＋繁中內文說明根因與修法，結尾附 Playwright 驗證結果
- 每個修復都要有對應的 Playwright 測試與回歸
- 回報使用者：先講結論、白話解釋根因、明確告訴他要做什麼（開兩次 App 等）
- 出問題先要黑盒子截圖（版本號連點 3 下），用數據說話
- **並行開發（多 session，血淚規則）**：這支專案常有多個 session 同時改。
  1. **每次動工前、每批模組化拆分前，先 `git fetch`** 對齊 `gh-pages`/`Sl6cq` 最新，別在舊基礎上做。
  2. push 被拒（non-fast-forward）＝有人先推了 → **rebase / cherry-pick 到對方最新之上，絕不覆蓋對方成果**。
  3. **先看清楚對方改了什麼**（`git diff <對方commit>`），衝突處**兩邊功能都要保留**。
     例：v255 拆 util 時撞到對方 v254 把 `_fareLineHtml` 加了第二參數 `workMsVal`（$X/hr），
     解法是把那個新簽章一併搬進 util.js、薄包裝轉傳第二參數 → 兩個 session 成果都在。
  4. 版本號取「對方最新 ＋1」；force-with-lease 只用在替換自己被跳過的孤兒 commit。
- **模組化拆分慣例**：`window.MaptripXxx` 命名空間、零 build、`<script>` 依序載（被依賴者先載）。
  抽出時**用 app.js 真實邏輯逐字搬**（不是骨架/重寫），app.js 留同名薄包裝轉呼叫 → 呼叫端零改動；
  每塊配「回歸測試（模組 vs 原版逐字相同）＋瀏覽器接線測試」。
  已抽：`util.js`（工具）、`geo-gate.js`（品質閘門）、`geo-clean.js`（飄移清理）、`snap.js`（OSRM 貼路）、
  `screenshot.js`（截圖）、`replay.js`（回放，第一個依賴注入）、`recorder.js`（錄製狀態機，v259，
  生命週期/復原/鎖屏方塊/GPS 監看；共用活狀態 activeTrip/activePolyline 留 app.js 經注入，
  onGpsUpdate 逐點收錄刻意留 app.js＝GPS 熱路徑零改動；見 `docs/錄製狀態機-功能與運作邏輯.md`）、
  **v260 一批再抽 5 個**：`icons.js`（地圖圖示工廠，純函式）、`fare-dialog.js`（車資對話框，只碰 DOM）、
  `storage.js`（序列化/合併存檔/壓實/墓碑/營業日，store.js 之上的高階持久化；注入 getTodayTrips；
  retrySnapBacklog/loadTodayFromStorage 因重畫地圖留 app.js）、`sync-ui.js`（登入閘門/同步面板 UI，
  sync.js 之上；refreshAfterSync 留 app.js）、`orient.js`（羅盤/朝車頭/方向光束，依賴注入 map 與
  heading 狀態；對外開 cancelBearingAnim/syncBearingFromMap 供 initMap 手勢/rotate 呼叫）、
  `manual-trips.js`（v328，記帳者補登紀錄的顯示層合併 MaptripManual，不進 days）、
  `preview-gestures.js`（v1.1.413，歷史預覽地圖手勢鎖定 MaptripPreviewGestures，純函式 lock/unlock/recenter，map 傳入）。
  **app.js 3909→2225 行**。剩多為歷史清單/單趟預覽 UI（重耦合 map/圖層/DOM，逐一小抽即可）。
  後續新模組：`nav.js`（一鍵導航選單）、`nearby.js`（找附近加油/停車/超商，Overpass）、
  `addr-search.js`（搜尋地址）、`search-menu.js`（右下角搜尋 FAB speed-dial）、
  `cancel-fee.js`（客人取消快速收款，一鍵記一筆 $40 刷卡＝無路線完成紀錄，走 saveTripFinal 落盤＋同步；
  底部列「🚫 取消收款」鈕；測試 `cancelfee-test.js` 15 項）。
- **客人取消收款（cancel-fee.js）**：底部列「🚫 取消收款」按下即記一筆 **$40 刷卡**（當下時間、coords 空、
  label='客人取消'、cancelFee:true），沿用 `saveTripFinal`（無座標安全：drawTripLine 略過畫線、清單/金額照常、
  saveTodayToStorage 內含雲端同步）。金額改 `js/cancel-fee.js` 的 `FEE`。
