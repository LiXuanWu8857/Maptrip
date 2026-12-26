// ⚠️ 此檔案只加入「主 App target（App）」
// 手機主視窗用 scene 生命週期建立：window 一定附著在 UIWindowScene 上，
// WKWebView 才拿得到正確的繪圖/裝置 context（否則 CARenderServer 失敗＝黑畫面）。
// 不依賴 Main.storyboard（已遺失），root VC 直接程式碼建立。

import UIKit

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var waitingForUnlock: NSObjectProtocol?

    func scene(_ scene: UIScene,
               willConnectTo session: UISceneSession,
               options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: windowScene)
        self.window = window
        // v1.1.501（12/26 重開機血淚）：重開機後還沒解鎖過，App 的檔案（網頁儲存、state.json、文件資料夾）
        // 都被系統加密讀不到。這時候載入網頁＝看到空的行程/沒登入，還會用空資料寫備份。
        // → 還沒解鎖就先放一個空白畫面，等系統說「資料可以讀了」才建立網頁。
        if UIApplication.shared.isProtectedDataAvailable {
            window.rootViewController = MainViewController()
        } else {
            window.rootViewController = UIViewController()
            waitingForUnlock = NotificationCenter.default.addObserver(
                forName: UIApplication.protectedDataDidBecomeAvailableNotification,
                object: nil, queue: .main) { [weak self] _ in
                    guard let self = self else { return }
                    if let o = self.waitingForUnlock { NotificationCenter.default.removeObserver(o); self.waitingForUnlock = nil }
                    self.window?.rootViewController = MainViewController()
            }
        }
        window.makeKeyAndVisible()
    }
}
