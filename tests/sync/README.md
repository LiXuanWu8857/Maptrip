# 同步／備份測試（v1.1.499）

- `switch-refill.test.js`：換帳號 6 次＋兩種故障（下載監聽報錯、下載監聽不送資料），18 項。需要 Auth＋Firestore 模擬器：
  ```
  npm i firebase-tools@13 firebase@10 fake-indexeddb@6 --legacy-peer-deps
  # firebase.json: { "firestore": { "rules": "<repo>/firestore.rules" }, "emulators": { "firestore": { "port": 8085 }, "auth": { "port": 9099 } } }
  NO_PROXY=127.0.0.1,localhost npx firebase emulators:exec --only firestore,auth --project maptrip-test "node tests/sync/switch-refill.test.js ."
  ```
  v1.1.498 跑同一組：故障情境 3 項失敗（本機一直空、面板顯示舊數字）。
- `file-backup.test.js`：本機空不寫、最大的 full 不被擠掉，13 項，免模擬器：`node tests/sync/file-backup.test.js .`
