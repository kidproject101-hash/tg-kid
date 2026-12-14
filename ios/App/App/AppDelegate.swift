import UIKit
import WebKit
import Capacitor

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate, WKScriptMessageHandler {

    var window: UIWindow?
    private var iconBridgeAttached = false

    private func attachIconBridgeIfNeeded() {
        if iconBridgeAttached { return }
        if let vc = window?.rootViewController as? CAPBridgeViewController,
           let wv = vc.webView {
            wv.configuration.userContentController.add(self, name: "tgkidIcon")
            iconBridgeAttached = true
        }
    }

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        DispatchQueue.main.async { [weak self] in
            self?.attachIconBridgeIfNeeded()
        }
        return true
    }

    func applicationWillResignActive(_ application: UIApplication) {}
    func applicationDidEnterBackground(_ application: UIApplication) {}
    func applicationWillEnterForeground(_ application: UIApplication) {}

    func applicationDidBecomeActive(_ application: UIApplication) {
        attachIconBridgeIfNeeded()
    }

    func applicationWillTerminate(_ application: UIApplication) {}

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "tgkidIcon" else { return }
        let key = (message.body as? String) ?? "logo"
        DispatchQueue.main.async {
            guard UIApplication.shared.supportsAlternateIcons else { return }
            let target: String? = (key == "icon") ? "AppIconAlt" : nil
            if UIApplication.shared.alternateIconName != target {
                UIApplication.shared.setAlternateIconName(target, completionHandler: nil)
            }
        }
    }

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }
}
