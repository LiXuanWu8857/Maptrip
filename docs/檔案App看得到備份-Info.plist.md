# 讓「檔案」App 看得到 Maptrip備份（Info.plist，v1.1.499）

12/20 發現：`~/Claude/Maptrip` 這份 Xcode 專案的 `ios/App/App/Info.plist` 少了兩個設定，
所以 App 每天寫的 `Documents/Maptrip備份/`（file-backup.js）在「檔案」App 裡看不到，要救資料只能用 Xcode/devicectl 抓。

需要的兩個 key：

| key | 值 | 作用 |
|---|---|---|
| `UIFileSharingEnabled` | YES | App 的「文件」資料夾開放給「檔案」App／Mac Finder |
| `LSSupportsOpeningDocumentsInPlace` | YES | 在「檔案」App →「我的 iPhone」底下顯示 Maptrip 資料夾 |

## 步驟（Mac 終端機，不用手動改 XML）

```
cd ~/Claude/Maptrip/ios/App/App
/usr/libexec/PlistBuddy -c "Add :UIFileSharingEnabled bool true" Info.plist || /usr/libexec/PlistBuddy -c "Set :UIFileSharingEnabled true" Info.plist
/usr/libexec/PlistBuddy -c "Add :LSSupportsOpeningDocumentsInPlace bool true" Info.plist || /usr/libexec/PlistBuddy -c "Set :LSSupportsOpeningDocumentsInPlace true" Info.plist
/usr/libexec/PlistBuddy -c "Print :UIFileSharingEnabled" -c "Print :LSSupportsOpeningDocumentsInPlace" Info.plist
```

最後一行應該印出兩個 `true`（中間若出現 `Entry Already Exists` 是正常的，代表原本就有、改成用 Set）。

然後：iPhone 接線、解鎖 → Xcode 開 `~/Claude/Maptrip/ios/App/App.xcworkspace` → 按 ▶ Run。
**不要先刪 App**，直接蓋過去安裝，本機行程和備份檔都會留著。

裝好後：檔案 App →「瀏覽」→「我的 iPhone」→ Maptrip → Maptrip備份，應該看到 maptrip-latest.json、maptrip-full-*.json。

只改 Info.plist、不動網頁程式，所以和 OTA 無關；之後每次在新 Mac 重建 iOS 專案都要再加一次（`Info-plist-加入.xml` 已含這兩項）。
