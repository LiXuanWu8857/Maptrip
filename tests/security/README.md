# 資安測試（v1.1.498）

- `firestore-rules.test.js`：Firestore 規則 62 項（模擬器）。
  ```
  npm i firebase-tools@13 @firebase/rules-unit-testing@3 firebase@10 --legacy-peer-deps
  # firebase.json: { "firestore": { "rules": "<repo>/firestore.rules" }, "emulators": { "firestore": { "port": 8085 } } }
  npx firebase emulators:exec --only firestore --project maptrip-test "node tests/security/firestore-rules.test.js firestore.rules"
  ```
  舊規則（v1.1.497）跑同一組：29 項失敗＝29 個洞。
- `safe-data.test.js`：`js/safe-data.js` 消毒＋`manual-trips.js` 整合 12 項：`node tests/security/safe-data.test.js .`
