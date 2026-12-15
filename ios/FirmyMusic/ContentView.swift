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
        let shim = WKUserScript(source: """
        window.FirmyMobileNative = {
          openVKAuth: function(url) {
            return new Promise(function(resolve){ window.__firmyVkAuthResolve = resolve; window.webkit.messageHandlers.native.postMessage({type:'openVKAuth', url:url}); });
          },
          fetchJson: function(url, options) {
            return new Promise(function(resolve, reject){
              const id = 'f' + Math.random().toString(36).slice(2) + Date.now();
              window.__firmyFetch = window.__firmyFetch || {};
              window.__firmyFetch[id] = {resolve:resolve, reject:reject};
              window.webkit.messageHandlers.native.postMessage({type:'fetch', id:id, url:url, options: options || {}});
            });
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
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        let wv = WKWebView(frame: .zero, configuration: config)
        wv.navigationDelegate = self
        wv.uiDelegate = self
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
        } else if type == "fetch" {
            handleFetch(body: body)
        }
    }

    private func handleFetch(body: [String: Any]) {
        let id = body["id"] as? String ?? ""
        guard let urlStr = body["url"] as? String, let url = URL(string: urlStr) else {
            sendFetchError(id: id, message: "Bad URL")
            return
        }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.setValue("KateMobileAndroid/56 lite-447 (Android 4.4.2; SDK 19; x86; unknown Android SDK built for x86; en)", forHTTPHeaderField: "User-Agent")
        if let options = body["options"] as? [String: Any] {
            if let method = options["method"] as? String { req.httpMethod = method }
            if let headers = options["headers"] as? [String: String] {
                for (k,v) in headers { req.setValue(v, forHTTPHeaderField: k) }
            }
            if let bodyStr = options["body"] as? String { req.httpBody = bodyStr.data(using: .utf8) }
        }
        let task = URLSession.shared.dataTask(with: req) { data, response, error in
            if let error = error {
                self.sendFetchError(id: id, message: error.localizedDescription)
                return
            }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let text = String(data: data ?? Data(), encoding: .utf8) ?? ""
            self.sendFetchResult(id: id, status: status, text: text)
        }
        task.resume()
    }

    private func sendFetchResult(id: String, status: Int, text: String) {
        let payload: [String: Any] = ["ok": true, "status": status, "text": text]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        let js = "window.__firmyResolveFetch && window.__firmyResolveFetch(\(jsonString(id)), \(json));"
        DispatchQueue.main.async { self.mainWebView?.evaluateJavaScript(js, completionHandler: nil) }
    }

    private func sendFetchError(id: String, message: String) {
        let payload: [String: Any] = ["ok": false, "error": message]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        let js = "window.__firmyResolveFetch && window.__firmyResolveFetch(\(jsonString(id)), \(json));"
        DispatchQueue.main.async { self.mainWebView?.evaluateJavaScript(js, completionHandler: nil) }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let urlStr = navigationAction.request.url?.absoluteString {
            if handlePossibleVKToken(urlStr: urlStr, from: webView) {
                decisionHandler(.cancel)
                return
            }
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let urlStr = webView.url?.absoluteString else { return }
        _ = handlePossibleVKToken(urlStr: urlStr, from: webView)

        // If we're on blank.html but couldn't parse token from URL, try JS extraction (fragment sometimes hidden)
        if webView == authWebView && urlStr.contains("oauth.vk.com/blank.html") {
            let js = "(function(){ return location.href + '|' + (location.hash||'') + '|' + (document.body ? document.body.innerText : ''); })()"
            webView.evaluateJavaScript(js) { result, _ in
                if let s = result as? String {
                    _ = self.handlePossibleVKToken(urlStr: s, from: webView)
                }
            }
        }
    }

    @discardableResult
    private func handlePossibleVKToken(urlStr: String, from webView: WKWebView) -> Bool {
        guard urlStr.contains("oauth.vk.com/blank.html") else { return false }
        // try URL fragment
        if let comps = URLComponents(string: urlStr), let fragment = comps.fragment, !fragment.isEmpty {
            let params = parseFragment(fragment)
            let token = params["access_token"] ?? ""
            let userId = params["user_id"] ?? ""
            if !token.isEmpty {
                injectToken(token: token, userId: userId)
                DispatchQueue.main.async { self.showAuth = false }
                return true
            }
            if let err = params["error"] {
                // let user see error in sheet; don't auto-close
                print("VK auth error: \(err)")
            }
        }
        // also try parsing full string
        if let range = urlStr.range(of: "access_token=") {
            let tail = String(urlStr[range.lowerBound...])
            let params = parseFragment(tail)
            let token = params["access_token"] ?? ""
            let userId = params["user_id"] ?? ""
            if !token.isEmpty {
                injectToken(token: token, userId: userId)
                DispatchQueue.main.async { self.showAuth = false }
                return true
            }
        }
        return false
    }

    private func parseFragment(_ fragment: String) -> [String: String] {
        var out: [String: String] = [:]
        for pair in fragment.split(separator: "&") {
            let parts = pair.split(separator: "=", maxSplits: 1).map(String.init)
            if parts.count == 2 { out[parts[0]] = parts[1].removingPercentEncoding ?? parts[1] }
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
            setTimeout(function(){ try{ location.reload(); }catch(e){} }, 150);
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
                ToolbarItem(placement: .confirmationAction) {
                    Button("Готово") {
                        // try extract from current auth webview URL
                        if let url = model.authWebView?.url?.absoluteString {
                            _ = model.handlePossibleVKTokenFromOutside(urlStr: url)
                        }
                        dismiss()
                    }
                }
            }
        }
    }
}

extension WebPlayerModel {
    @discardableResult
    func handlePossibleVKTokenFromOutside(urlStr: String) -> Bool {
        return handlePossibleVKToken(urlStr: urlStr, from: authWebView ?? mainWebView!)
    }
}

struct AuthWebView: UIViewRepresentable {
    @ObservedObject var model: WebPlayerModel
    let url: URL
    func makeUIView(context: Context) -> WKWebView { model.makeAuthWebView(url: url) }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}
