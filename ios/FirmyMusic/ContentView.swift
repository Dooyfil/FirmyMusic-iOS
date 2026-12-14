import SwiftUI
import WebKit

struct ContentView: View {
    @StateObject private var model = WebPlayerModel()

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            WebPlayerView(model: model)
                .ignoresSafeArea(edges: .bottom)
        }
        .sheet(isPresented: $model.showAuth) {
            VKAuthSheet(model: model)
                .preferredColorScheme(.dark)
        }
    }
}

final class WebPlayerModel: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    @Published var showAuth = false
    var authWebView: WKWebView?
    var pendingAuthURL: URL?
    weak var mainWebView: WKWebView?

    func makeMainWebView() -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        let ucc = WKUserContentController()
        ucc.add(self, name: "native")
        const shim = WKUserScript(source: """
        window.FirmyMobileNative = {
          openVKAuth: function(url) {
            return new Promise(function(resolve){ window.__firmyVkAuthResolve = resolve; window.webkit.messageHandlers.native.postMessage({type:'openVKAuth', url:url}); });
          }
        };
        """, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        ucc.addUserScript(shim)
        config.userContentController = ucc

        let wv = WKWebView(frame: .zero, configuration: config)
        wv.navigationDelegate = self
        wv.uiDelegate = self
        wv.isOpaque = false
        wv.backgroundColor = .black
        wv.scrollView.backgroundColor = .black
        wv.scrollView.contentInsetAdjustmentBehavior = .never
        mainWebView = wv

        if let url = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "app") {
            let dir = url.deletingLastPathComponent()
            wv.loadFileURL(url, allowingReadAccessTo: dir)
        }
        return wv
    }

    func makeAuthWebView(url: URL) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        let wv = WKWebView(frame: .zero, configuration: config)
        wv.navigationDelegate = self
        authWebView = wv
        wv.load(URLRequest(url: url))
        return wv
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "native", let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        if type == "openVKAuth" {
            if let s = body["url"] as? String, let url = URL(string: s) {
                DispatchQueue.main.async {
                    self.pendingAuthURL = url
                    self.showAuth = true
                }
            }
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let url = navigationAction.request.url?.absoluteString {
            if url.hasPrefix("https://oauth.vk.com/blank.html") {
                if let comps = URLComponents(string: url), let fragment = comps.fragment {
                    let params = parseFragment(fragment)
                    let token = params["access_token"] ?? ""
                    let userId = params["user_id"] ?? ""
                    if !token.isEmpty {
                        injectToken(token: token, userId: userId)
                        DispatchQueue.main.async { self.showAuth = false }
                        decisionHandler(.cancel)
                        return
                    }
                }
            }
        }
        decisionHandler(.allow)
    }

    private func parseFragment(_ fragment: String) -> [String: String] {
        var out: [String: String] = [:]
        for pair in fragment.split(separator: "&") {
            let parts = pair.split(separator: "=", maxSplits: 1).map(String.init)
            if parts.count == 2 { out[parts[0]] = parts[1] }
        }
        return out
    }

    private func injectToken(token: String, userId: String) {
        let js = """
        (function(){
          try {
            if(window.firmy && window.firmy.setVKCredentials){
              window.firmy.setVKCredentials(\(jsonString(token)), \(jsonString(userId)));
            }
            if(window.__firmyVkAuthResolve){ window.__firmyVkAuthResolve({ok:true, token:\(jsonString(token)), userId:\(jsonString(userId))}); window.__firmyVkAuthResolve=null; }
            location.reload();
          } catch(e) { console.error(e); }
        })();
        """
        DispatchQueue.main.async {
            self.mainWebView?.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    private func jsonString(_ s: String) -> String {
        let data = try? JSONSerialization.data(withJSONObject: s, options: [])
        return String(data: data ?? Data("\"\"".utf8), encoding: .utf8) ?? "\"\""
    }
}

struct WebPlayerView: UIViewRepresentable {
    @ObservedObject var model: WebPlayerModel
    func makeUIView(context: Context) -> WKWebView { model.makeMainWebView() }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

struct VKAuthSheet: View {
    @ObservedObject var model: WebPlayerModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationView {
            VStack(spacing: 0) {
                if let url = model.pendingAuthURL {
                    AuthWebView(model: model, url: url)
                        .ignoresSafeArea(edges: .bottom)
                } else {
                    Text("Нет URL авторизации")
                        .foregroundColor(.white)
                        .padding()
                }
            }
            .navigationTitle("Вход в VK")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Закрыть") { dismiss() }
                }
            }
        }
    }
}

struct AuthWebView: UIViewRepresentable {
    @ObservedObject var model: WebPlayerModel
    let url: URL
    func makeUIView(context: Context) -> WKWebView { model.makeAuthWebView(url: url) }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}
