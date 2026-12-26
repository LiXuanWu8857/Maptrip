# 行程不再遺失測試（v1.1.501）

免模擬器、免安裝套件（node 內建 vm＋假 Capacitor 檔案外掛＋假 Firebase）：

```
node tests/vault/vault.test.js .      # 保險箱：重開機清空、OTA 換版、未解鎖、寫一半當掉、換帳號、刪除不復活、記錄中接回、備份只增不減（35）
node tests/vault/outbox.test.js .     # 上傳待辦：斷網、重開 App、卡住逾時、未登入、上傳途中又存檔（17）
node tests/vault/sync-e2e.test.js .   # 端到端：重現 12/26、聯集不蓋別台、換帳號不污染、登入失效提示（16）
```

`browser.test.js` 需要 Playwright＋chromium：真的 index.html、假檔案外掛，清空 WebView 後自動補回、零 pageerror。
說明見 `docs/行程不再遺失-v1.1.501.md`。
