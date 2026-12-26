// ⚠️ 此檔案只加入「主 App target（App）」
//
// 離線冷開 Phase 2（v1.1.495）：App 一律從「機身本地」載入網頁（固定 origin capacitor://localhost），
// 不再遠端載入 GitHub Pages → 沒網路也一定開得起來；行程資料（IndexedDB/localStorage）永遠在同一個 origin。
//
// 網頁更新不用重新打包：js/ota.js 在背景把 gh-pages 最新版下載到
//   Library/NoCloud/maptrip-ota/<版本資料夾>/
// 並在 state.json 寫 pending；下次冷啟動時這裡把 pending 換成 active 載入。
//
// 保險：
//   ・新版若連續 3 次開機都沒能回報「正常」（ota.js 開機 20 秒後寫 healthy），自動退回上一版／機身副本。
//   ・Xcode 重新安裝的機身副本若比已下載的版本新，直接用機身副本。
//   ・state.json 的 mode = "remote" → 改回舊的遠端載入（同步面板有開關；換 origin 會看不到沒上雲的行程）。
//   ・kMapTripUseLocalBundle 設 false ＝整個功能關掉，跟以前完全一樣。

import Foundation

let kMapTripUseLocalBundle = true

enum MapTripOTA {

    static let maxBadLaunches = 3

    static var baseDir: URL? {
        guard let lib = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask).first else { return nil }
        return lib.appendingPathComponent("NoCloud", isDirectory: true)
                  .appendingPathComponent("maptrip-ota", isDirectory: true)
    }

    static var stateURL: URL? { baseDir?.appendingPathComponent("state.json") }

    static var bundleDir: URL? { Bundle.main.resourceURL?.appendingPathComponent("public", isDirectory: true) }

    // MARK: - state.json（與 js/ota.js 共用格式）

    static func readState() -> [String: Any] {
        guard let u = stateURL, let d = try? Data(contentsOf: u),
              let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { return [:] }
        return o
    }

    /// v1.1.501：state.json 存在卻讀不到（還沒解鎖等）＝不能當成「沒有設定」，否則會退回機身舊版、還把 state.json 蓋掉
    static var stateUnreadable: Bool {
        guard let u = stateURL, FileManager.default.fileExists(atPath: u.path) else { return false }
        return (try? Data(contentsOf: u)) == nil
    }

    static func writeState(_ s: [String: Any]) {
        guard let base = baseDir, let u = stateURL else { return }
        try? FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        if let d = try? JSONSerialization.data(withJSONObject: s) { try? d.write(to: u, options: .atomic) }
    }

    // MARK: - 版本工具

    static func dirURL(_ name: String?) -> URL? {
        guard let name = name, !name.isEmpty, !name.contains("/"), !name.hasPrefix(".") else { return nil }
        return baseDir?.appendingPathComponent(name, isDirectory: true)
    }

    static func isValid(_ dir: URL?) -> Bool {
        guard let dir = dir else { return false }
        return FileManager.default.fileExists(atPath: dir.appendingPathComponent("index.html").path)
            && FileManager.default.fileExists(atPath: dir.appendingPathComponent("version.json").path)
    }

    static func version(of dir: URL?) -> String {
        guard let dir = dir, let d = try? Data(contentsOf: dir.appendingPathComponent("version.json")),
              let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
              let v = o["version"] as? String else { return "0" }
        return v
    }

    /// "1.1.495" vs "1.1.94"：逐段數字比大小。a > b 回傳 true。
    static func isNewer(_ a: String, than b: String) -> Bool {
        let pa = a.split(separator: ".").map { Int($0) ?? 0 }
        let pb = b.split(separator: ".").map { Int($0) ?? 0 }
        for i in 0..<max(pa.count, pb.count) {
            let x = i < pa.count ? pa[i] : 0, y = i < pb.count ? pb[i] : 0
            if x != y { return x > y }
        }
        return false
    }

    // MARK: - 開機決定載入哪一份

    enum Launch { case remote; case bundle; case snapshot(URL) }

    static func resolveLaunch() -> Launch {
        guard kMapTripUseLocalBundle else { return .remote }
        if stateUnreadable { return .bundle }       // 讀不到就這次先用機身副本，但不要寫 state.json（不弄丟已下載的新版）
        var s = readState()
        if (s["mode"] as? String) == "remote" { return .remote }

        let bundleVer = version(of: bundleDir)
        var healthy = (s["healthy"] as? [String]) ?? []
        var bad = (s["bad"] as? [String]) ?? []
        var launches = (s["launches"] as? [String: Int]) ?? [:]
        var active = s["active"] as? String
        var previous = s["previous"] as? String

        // 1) 下載好的新版 → 換上
        if let p = s["pending"] as? String {
            if !bad.contains(p), isValid(dirURL(p)), isNewer(version(of: dirURL(p)), than: bundleVer) {
                if let a = active, a != p { previous = a }
                active = p
                launches[p] = 0
            }
            s["pending"] = NSNull()
        }

        // 2) 目前這份壞了／比機身舊（Xcode 剛裝了新的機身副本）→ 用機身
        if let a = active {
            if !isValid(dirURL(a)) || !isNewer(version(of: dirURL(a)), than: bundleVer) { active = nil }
        }

        // 3) 還沒被證實正常的新版：累計開機次數，連續失敗就退回
        if let a = active, !healthy.contains(a) {
            let n = (launches[a] ?? 0) + 1
            launches[a] = n
            if n > maxBadLaunches {
                bad.append(a)
                launches[a] = nil
                if let p = previous, p != a, healthy.contains(p), isValid(dirURL(p)),
                   isNewer(version(of: dirURL(p)), than: bundleVer) {
                    active = p
                } else {
                    active = nil
                }
                previous = nil
            }
        }

        healthy = healthy.filter { $0 == active || $0 == previous }
        s["active"] = active.map { $0 as Any } ?? NSNull()
        s["previous"] = previous.map { $0 as Any } ?? NSNull()
        s["healthy"] = healthy
        s["bad"] = Array(bad.suffix(10))
        s["launches"] = launches
        s["bundleVersion"] = bundleVer
        s["launchedAt"] = Date().timeIntervalSince1970 * 1000
        writeState(s)

        if let a = active, let u = dirURL(a) { return .snapshot(u) }
        return .bundle
    }
}
