import UIKit
import WebKit

/// Shows the same page as the Mac version, with phone.js standing in for the server.
final class BoardViewController: UIViewController, WKUIDelegate, WKNavigationDelegate {
    private(set) var webView: WKWebView!

    override func loadView() {
        let configuration = WKWebViewConfiguration()
        configuration.setURLSchemeHandler(LocalFiles(), forURLScheme: LocalFiles.scheme)
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        for name in ["library.js", "phone.js"] {
            let url = Bundle.main.resourceURL!.appending(path: "public/\(name)")
            let source = try! String(contentsOf: url, encoding: .utf8)
            configuration.userContentController.addUserScript(
                WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        webView = WKWebView(frame: .zero, configuration: configuration)
        webView.uiDelegate = self
        webView.navigationDelegate = self
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.isOpaque = false
        webView.backgroundColor = .black
        #if DEBUG
        webView.isInspectable = true
        #endif
        view = webView
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        webView.load(URLRequest(url: LocalFiles.home))
    }

    // iOS can end the page's process to free memory; bring it back instead of showing a blank screen.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        action.request.url?.scheme == LocalFiles.scheme ? .allow : .cancel
    }

    // MARK: alert, confirm and prompt, which a web view leaves to the app

    private func ask(_ message: String, field: String? = nil, cancel: Bool = true, done: @escaping (UIAlertController?) -> Void) {
        guard presentedViewController == nil else { return done(nil) }
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        if let field { alert.addTextField { $0.text = field; $0.clearButtonMode = .whileEditing } }
        if cancel { alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in done(nil) }) }
        alert.addAction(UIAlertAction(title: "OK", style: .default) { [unowned alert] _ in done(alert) })
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        ask(message, cancel: false) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        ask(message) { completionHandler($0 != nil) }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        ask(prompt, field: defaultText ?? "") { completionHandler($0?.textFields?.first?.text) }
    }
}
