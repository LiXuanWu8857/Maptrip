# 離線開啟根治（v1.1.482）：讓 iOS App 裡的 Service Worker 真的生效

## 根因（2026-12-11 使用者回報：早上沒網路 App 開不起來）
- App 是遠端載入 `server.url`（GitHub Pages）。v1.1.471 的離線方案靠 `sw.js`（離線時回快取的 index.html）。
- **但 iOS 的 WKWebView 只有在設定 App-Bound Domains 時才提供 Service Worker**
  （沒設時 `navigator.serviceWorker` 根本是 undefined → `sw.js` 從未在 App 內註冊，只在 Safari 測試有效）。
- 所以 App 冷開機＋沒網路 → 遠端主頁載不到 → 停在機身 `www/index.html` 的「正在載入…」轉圈頁，永遠不會自己恢復。
- 連帶：網頁沒開起來期間 JS 不在跑，背景 GPS 的回呼也沒人收 → 行程軌跡斷掉；
  等 App 開起來接回行程，第一個新 GPS 點會跟中斷前最後一點**直線相連**（截圖那條藍直線）。

## 修法
1. `capacitor.config.json`
   - `ios.limitsNavigationsToAppBoundDomains: true`（Capacitor 依此設定 WKWebView，開啟 SW）
   - `server.errorPath: "index.html"`（主頁載入失敗時顯示機身備援頁）
2. `www/index.html` 備援頁：每 3 秒探測 GitHub Pages，一連上自動跳回線上 App（不用手動重開）。
3. 黑盒子：`boot ok` 後面帶 `sw:none / sw:off / sw:on`；接回行程記 `rec resume gap Ns`。
   換殼後黑盒子應從 `sw:none` 變成 `sw:on`（第二次開起）才算生效。

## 需要在 Mac / Xcode 做（使用者）
1. `git pull` 取得新的 `capacitor.config.json` 與 `www/index.html`。
2. Xcode 專案 `ios/App/App/Info.plist` 加入：
   ```xml
   <key>WKAppBoundDomains</key>
   <array>
     <string>lixuanwu8857.github.io</string>
     <string>localhost</string>
   </array>
   ```
3. `npx cap sync ios` → Xcode Run（可跟每週重簽一起做）。
4. **有網路時**開 App 兩次（讓 SW 安裝並快取），之後沒網路也能開。

## 風險與退回
- App-Bound 模式下 WebView 只能「導覽」到清單網域；外部連結（Google 地圖、55688 等）本來就是用 URL scheme / 系統開啟，不受影響。
  Firebase 登入是 email/密碼（REST），不需導覽到其他網域。
- 已知坑：只加 Info.plist 不設 `limitsNavigationsToAppBoundDomains` 會讓 Capacitor 外掛（含背景定位）失效 → 兩個一定要一起設。
- 若換殼後任何外掛異常：刪掉 Info.plist 的 `WKAppBoundDomains` 與 config 的 `limitsNavigationsToAppBoundDomains`，sync 再 Run 即回到原狀。
