import UIKit
import WebKit
import UserNotifications
import Capacitor

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate, WKScriptMessageHandler, UNUserNotificationCenterDelegate {

    var window: UIWindow?
    private var bridgesAttached = false

    private func attachWebBridgesIfNeeded() {
        if bridgesAttached { return }
        if let vc = window?.rootViewController as? CAPBridgeViewController,
           let wv = vc.webView {
            let ucc = wv.configuration.userContentController
            ucc.add(self, name: "tgkidIcon")
            ucc.add(self, name: "tgkidNotify")
            bridgesAttached = true
        }
    }

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        DispatchQueue.main.async { [weak self] in
            self?.attachWebBridgesIfNeeded()
        }
        return true
    }

    func applicationWillResignActive(_ application: UIApplication) {}
    func applicationDidEnterBackground(_ application: UIApplication) {}
    func applicationWillEnterForeground(_ application: UIApplication) {}

    func applicationDidBecomeActive(_ application: UIApplication) {
        attachWebBridgesIfNeeded()
    }

    func applicationWillTerminate(_ application: UIApplication) {}

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.name == "tgkidIcon" {
            let key = (message.body as? String) ?? "logo"
            DispatchQueue.main.async {
                guard UIApplication.shared.supportsAlternateIcons else { return }
                let target: String? = (key == "icon") ? "AppIconAlt" : nil
                if UIApplication.shared.alternateIconName != target {
                    UIApplication.shared.setAlternateIconName(target, completionHandler: nil)
                }
            }
            return
        }
        if message.name == "tgkidNotify" {
            guard let dict = message.body as? [String: Any],
                  let action = dict["action"] as? String else { return }
            let center = UNUserNotificationCenter.current()
            if action == "request" {
                center.requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
            } else if action == "badge" {
                let count = max(0, (dict["count"] as? Int) ?? 0)
                DispatchQueue.main.async {
                    UIApplication.shared.applicationIconBadgeNumber = count
                }
            } else if action == "show" {
                let title = (dict["title"] as? String) ?? "TG-KID"
                let body = (dict["body"] as? String) ?? "New message"
                let chatId = (dict["chatId"] as? String) ?? ""
                let sound = (dict["sound"] as? Bool) ?? false
                let content = UNMutableNotificationContent()
                content.title = title
                content.body = body
                if sound { content.sound = .default }
                if !chatId.isEmpty { content.userInfo = ["chatId": chatId] }
                let req = UNNotificationRequest(
                    identifier: "tgkid-\(chatId)-\(Int(Date().timeIntervalSince1970 * 1000))",
                    content: content,
                    trigger: nil
                )
                center.add(req, withCompletionHandler: nil)
            }
        }
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        if #available(iOS 14.0, *) {
            completionHandler([.banner, .list, .sound, .badge])
        } else {
            completionHandler([.alert, .sound, .badge])
        }
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        if let chatId = response.notification.request.content.userInfo["chatId"] as? String, !chatId.isEmpty {
            DispatchQueue.main.async { [weak self] in
                if let vc = self?.window?.rootViewController as? CAPBridgeViewController,
                   let wv = vc.webView,
                   let data = try? JSONSerialization.data(withJSONObject: [chatId], options: []),
                   let arrJson = String(data: data, encoding: .utf8) {
                    let arg = String(arrJson.dropFirst().dropLast())
                    wv.evaluateJavaScript("window.__tgkidOpenChat && window.__tgkidOpenChat(\(arg));", completionHandler: nil)
                }
            }
        }
        completionHandler()
    }

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }
}
