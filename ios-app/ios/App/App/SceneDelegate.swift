import UIKit
import WebKit
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = ShellViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}

class ShellViewController: CAPBridgeViewController {
    private var navigationWatcher: NavigationWatcher?
    private var offlineView: OfflineView?
    private weak var splashView: SplashView? // nil once it has faded out

    override func viewDidLoad() {
        // Added first, so it covers the web view while the first page loads.
        let splash = SplashView(frame: view.bounds)
        splash.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(splash)
        splashView = splash
        super.viewDidLoad()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        splashView?.play()
    }

    override func capacitorDidLoad() {
        guard let webView = webView else { return }
        // Capacitor leaves swipe-back off, and the app has no browser back button.
        webView.allowsBackForwardNavigationGestures = true

        let watcher = NavigationWatcher(forwardingTo: webView.navigationDelegate)
        watcher.onFail = { [weak self] url in
            self?.splashView?.dismiss()
            self?.showOffline(retrying: url)
        }
        watcher.onLoad = { [weak self] in
            self?.splashView?.dismiss()
            self?.hideOffline()
        }
        webView.navigationDelegate = watcher
        navigationWatcher = watcher // the web view holds its delegate weakly
    }

    private func showOffline(retrying url: URL?) {
        hideOffline()
        let offline = OfflineView(canGoBack: webView?.url != nil)
        offline.onRetry = { [weak self] in
            guard let self = self, let target = url ?? self.bridge?.config.serverURL else { return }
            self.webView?.load(URLRequest(url: target))
        }
        offline.onBack = { [weak self] in self?.hideOffline() }
        offline.frame = view.bounds
        offline.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(offline)
        offlineView = offline
    }

    private func hideOffline() {
        offlineView?.removeFromSuperview()
        offlineView = nil
    }
}

// Sits in front of Capacitor's navigation delegate to hear when a page fails to
// load, and passes every call on to it. Not Capacitor's server.errorPath, which
// also fires for a load that was merely cancelled and loses the page to retry.
final class NavigationWatcher: NSObject, WKNavigationDelegate {
    private weak var next: WKNavigationDelegate?
    var onFail: ((URL?) -> Void)?
    var onLoad: (() -> Void)?

    private static let networkErrors: Set<Int> = [
        NSURLErrorNotConnectedToInternet, NSURLErrorTimedOut, NSURLErrorCannotFindHost,
        NSURLErrorCannotConnectToHost, NSURLErrorNetworkConnectionLost, NSURLErrorDNSLookupFailed,
        NSURLErrorSecureConnectionFailed, NSURLErrorDataNotAllowed, NSURLErrorInternationalRoamingOff
    ]

    init(forwardingTo next: WKNavigationDelegate?) {
        self.next = next
    }

    override func responds(to aSelector: Selector!) -> Bool {
        return super.responds(to: aSelector) || (next?.responds(to: aSelector) ?? false)
    }

    override func forwardingTarget(for aSelector: Selector!) -> Any? {
        return next
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        next?.webView?(webView, didFinish: navigation)
        onLoad?()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        next?.webView?(webView, didFail: navigation, withError: error)
        report(error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        next?.webView?(webView, didFailProvisionalNavigation: navigation, withError: error)
        report(error)
    }

    private func report(_ error: Error) {
        let error = error as NSError
        guard error.domain == NSURLErrorDomain, Self.networkErrors.contains(error.code) else { return }
        onFail?(error.userInfo[NSURLErrorFailingURLErrorKey] as? URL)
    }
}

final class OfflineView: UIView {
    var onRetry: (() -> Void)?
    var onBack: (() -> Void)?

    init(canGoBack: Bool) {
        super.init(frame: .zero)
        // --cc-bg, --cc-muted and --cc-accent in public/styles.css
        backgroundColor = UIColor(red: 16 / 255, green: 19 / 255, blue: 34 / 255, alpha: 1)

        let title = UILabel()
        title.text = "Can't reach Campus Clash"
        title.font = .preferredFont(forTextStyle: .title2)
        title.textColor = .white

        let detail = UILabel()
        detail.text = "Check your connection, then try again."
        detail.font = .preferredFont(forTextStyle: .body)
        detail.textColor = UIColor(red: 164 / 255, green: 169 / 255, blue: 194 / 255, alpha: 1)

        for label in [title, detail] {
            label.numberOfLines = 0
            label.textAlignment = .center
            label.adjustsFontForContentSizeCategory = true
        }

        var filled = UIButton.Configuration.filled()
        filled.title = "Try again"
        filled.baseBackgroundColor = UIColor(red: 237 / 255, green: 88 / 255, blue: 88 / 255, alpha: 1)
        filled.baseForegroundColor = .white
        let retry = UIButton(configuration: filled, primaryAction: UIAction { [weak self] _ in self?.onRetry?() })

        var plain = UIButton.Configuration.plain()
        plain.title = "Back"
        plain.baseForegroundColor = .white
        let back = UIButton(configuration: plain, primaryAction: UIAction { [weak self] _ in self?.onBack?() })
        back.isHidden = !canGoBack

        let stack = UIStackView(arrangedSubviews: [title, detail, retry, back])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 12
        stack.setCustomSpacing(24, after: detail)
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerYAnchor.constraint(equalTo: centerYAnchor),
            stack.leadingAnchor.constraint(equalTo: safeAreaLayoutGuide.leadingAnchor, constant: 32),
            stack.trailingAnchor.constraint(equalTo: safeAreaLayoutGuide.trailingAnchor, constant: -32)
        ])
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }
}

// The app icon's mark, animated: the letterman C drops in, the script C crashes
// through it and both shudder. The art comes from
// design/app-icon/make_ios_options.py, each letter on the icon's 1024 canvas.
final class SplashView: UIView {
    // Seconds until the animation has finished, and the longest to wait for a page.
    private static let length: TimeInterval = 1.3
    private static let limit: TimeInterval = 10

    private let mark = UIView()
    private let block = UIImageView(image: UIImage(named: "SplashBlock"))
    private let script = UIImageView(image: UIImage(named: "SplashScript"))
    private var startedAt: Date?
    private var wantsDismiss = false

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = UIColor(red: 16 / 255, green: 19 / 255, blue: 34 / 255, alpha: 1)
        addSubview(mark)
        for letter in [block, script] {
            letter.alpha = 0
            mark.addSubview(letter)
        }
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        // bounds and center, not frame: the letters may be mid-transform
        let side = min(bounds.width, bounds.height)
        mark.bounds = CGRect(x: 0, y: 0, width: side, height: side)
        mark.center = CGPoint(x: bounds.midX, y: bounds.midY)
        for letter in [block, script] {
            letter.bounds = mark.bounds
            letter.center = CGPoint(x: side / 2, y: side / 2)
        }
    }

    func play() {
        guard startedAt == nil else { return }
        startedAt = Date()
        layoutIfNeeded()
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.limit) { [weak self] in self?.dismiss() }

        if UIAccessibility.isReduceMotionEnabled {
            block.alpha = 1
            script.alpha = 1
        } else {
            let unit = mark.bounds.width / 1024
            block.transform = CGAffineTransform(translationX: 0, y: -260 * unit)
            UIView.animate(withDuration: 0.5, delay: 0, usingSpringWithDamping: 0.65, initialSpringVelocity: 0) {
                self.block.alpha = 1
                self.block.transform = .identity
            }
            script.transform = CGAffineTransform(translationX: 520 * unit, y: 380 * unit).rotated(by: 35 * .pi / 180)
            UIView.animate(withDuration: 0.45, delay: 0.35, options: .curveEaseIn, animations: {
                self.script.alpha = 1
                self.script.transform = .identity
            }, completion: { _ in self.shudder() })
        }
        if wantsDismiss { dismiss() }
    }

    private func shudder() {
        let shake = CAKeyframeAnimation(keyPath: "transform.translation")
        shake.values = [(0, 0), (-5, -3), (5, 3), (-3, 1), (2, -1), (0, 0)]
            .map { NSValue(cgSize: CGSize(width: $0.0, height: $0.1)) }
        shake.duration = 0.3
        mark.layer.add(shake, forKey: "shudder")
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
    }

    // Waits for the animation to finish, then fades to the page.
    func dismiss() {
        wantsDismiss = true
        guard let startedAt = startedAt else { return }
        let wait = max(0, Self.length - Date().timeIntervalSince(startedAt))
        UIView.animate(withDuration: 0.25, delay: wait, options: [], animations: {
            self.alpha = 0
        }, completion: { _ in self.removeFromSuperview() })
    }
}
