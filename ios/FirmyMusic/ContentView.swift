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
        .sheet(isPresented: $model.showAuth, onDismiss: { model.authSheetDismissed() }) {
            VKAuthSheet(model: model)
                .preferredColorScheme(.dark)
        }
    }
}

final class WebPlayerModel: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    @Published var showAuth = false
    @Published var authError: String?
    @Published var authSessionID = 0
    var authWebView: WKWebView?
    var pendingAuthURL: URL?
    weak var mainWebView: WKWebView?
    private var authResolved = false

    private let kateUA = "KateMobileAndroid/56 lite-447 (Android 4.4.2; SDK 19; x86; unknown Android SDK built for x86; en)"
    private let vkAuthURL = "https://oauth.vk.com/authorize?client_id=2685278&display=mobile&redirect_uri=https://oauth.vk.com/blank.html&scope=audio,offline&response_type=token&v=5.131"

    // Poller injected into the VK auth webview: catches the access token from the
    // URL fragment OR from page text (VK sometimes renders the token as plain text
    // on blank.html which the user cannot copy).
    private let authPoller = """
    (function(){
      if(window.__vkTokenPollInstalled) return; window.__vkTokenPollInstalled = true;
      var stopped = false;
      function post(msg){ try{ window.webkit.messageHandlers.native.postMessage(msg); }catch(e){} }
      function scan(){
        if(stopped) return;
        var href = ''; try{ href = String(location.href || ''); }catch(e){}
        var text = ''; try{ var b = document.body; text = b ? String(b.innerText || b.textContent || '') : ''; }catch(e){}
        var src = href + '\\n' + text;
        var m = src.match(/access_token=([A-Za-z0-9._-]{10,})/) || src.match(/"access_token"\\s*:\\s*"([A-Za-z0-9._-]{10,})"/);
        if(m){
          var um = src.match(/user_id=(\\d+)/) || src.match(/"user_id"\\s*:\\s*"(\\d+)"/);
          stopped = true;
          post({type:'vkToken', token:m[1], userId: um ? um[1] : ''});
          return;
        }
        if(/oauth\\.vk\\.com|blank\\.html/.test(href)){
          if(/слишком много попыток|flood control|too many (requests|attempts)/i.test(text)){
            stopped = true;
            post({type:'vkAuthError', message:'VK временно ограничил вход с этого устройства («слишком много попыток»). Подожди 15–60 минут и повтори, либо вставь токен вручную в Настройках.'});
            return;
          }
        }
      }
      setInterval(scan, 250);
      scan();
    })();
    """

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
              var id = 'f' + Math.random().toString(36).slice(2) + Date.now();
              window.__firmyFetch = window.__firmyFetch || {};
              window.__firmyFetch[id] = {resolve:resolve, reject:reject};
              try{ window.webkit.messageHandlers.native.postMessage({type:'fetch', id:id, url:url, options: options || {}}); }
              catch(e){ delete window.__firmyFetch[id]; reject(e); }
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
        let ucc = WKUserContentController()
        ucc.add(self, name: "native")
        ucc.addUserScript(WKUserScript(source: authPoller, injectionTime: .atDocumentStart, forMainFrameOnly: false))
        config.userContentController = ucc
        let wv = WKWebView(frame: .zero, configuration: config)
        wv.navigationDelegate = self
        wv.uiDelegate = self
        authWebView = wv
        wv.load(URLRequest(url: url))
        return wv
    }

    // MARK: - JS -> native messages

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "native", let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        let sender = message.webView ?? mainWebView
        switch type {
        case "openVKAuth":
            if let s = body["url"] as? String, let url = URL(string: s) {
                DispatchQueue.main.async {
                    self.authResolved = false
                    self.authError = nil
                    self.authSessionID += 1
                    self.pendingAuthURL = url
                    self.showAuth = true
                }
            }
        case "fetch":
            handleFetch(body: body, to: sender)
        case "vkToken":
            let token = body["token"] as? String ?? ""
            let userId = body["userId"] as? String ?? ""
            if !token.isEmpty { captureToken(token: token, userId: userId) }
        case "vkAuthError":
            let msg = body["message"] as? String ?? "Не удалось войти в VK"
            failAuth(msg)
        default:
            break
        }
    }

    // MARK: - Native fetch bridge (CORS-free VK API access)

    private func handleFetch(body: [String: Any], to webView: WKWebView?) {
        let id = body["id"] as? String ?? ""
        guard let urlStr = body["url"] as? String, let url = URL(string: urlStr) else {
            sendFetch(id: id, ok: false, error: "Некорректный URL", to: webView)
            return
        }
        var req = URLRequest(url: url)
        req.timeoutInterval = 15
        req.httpMethod = "GET"
        req.setValue(kateUA, forHTTPHeaderField: "User-Agent")
        req.setValue("application/json, text/plain, */*", forHTTPHeaderField: "Accept")
        if let options = body["options"] as? [String: Any] {
            if let method = options["method"] as? String { req.httpMethod = method }
            if let headers = options["headers"] as? [String: String] {
                for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }
            }
            if let bodyStr = options["body"] as? String { req.httpBody = bodyStr.data(using: .utf8) }
        }
        let task = URLSession.shared.dataTask(with: req) { data, response, error in
            if let error = error {
                let ns = error as NSError
                let msg = (ns.domain == NSURLErrorDomain && ns.code == NSURLErrorTimedOut)
                    ? "VK не ответил (таймаут)"
                    : (error.localizedDescription)
                self.sendFetch(id: id, ok: false, error: msg, to: webView)
                return
            }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let text = String(data: data ?? Data(), encoding: .utf8) ?? ""
            if text.isEmpty && status >= 400 {
                self.sendFetch(id: id, ok: false, error: "HTTP \(status)", to: webView)
                return
            }
            self.sendFetch(id: id, ok: true, status: status, text: text, to: webView)
        }
        task.resume()
    }

    private func sendFetch(id: String, ok: Bool, status: Int = 0, text: String = "", error: String? = nil, to webView: WKWebView?) {
        var payload: [String: Any] = ["ok": ok]
        payload["status"] = status
        if ok { payload["text"] = text } else { payload["error"] = error ?? "Ошибка сети" }
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        let js = "window.__firmyResolveFetch && window.__firmyResolveFetch(\(jsonString(id)), \(json));"
        DispatchQueue.main.async {
            (webView ?? self.mainWebView)?.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    // MARK: - VK token capture (works from URL, fragment or visible page text)

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let urlStr = navigationAction.request.url?.absoluteString {
            if extractAndCapture(urlStr: urlStr) {
                decisionHandler(.cancel)
                return
            }
            if let msg = oauthError(in: urlStr), webView === authWebView {
                failAuth(msg)
                decisionHandler(.cancel)
                return
            }
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === authWebView else { return }
        // Scan the final page: URL + visible text (VK may render the token as text).
        let js = "(function(){try{return String(location.href||'')+'\\n'+String(document.body?(document.body.innerText||document.body.textContent||''):'');}catch(e){return String(location.href||'');}})()"
        webView.evaluateJavaScript(js) { result, _ in
            if let s = result as? String {
                _ = self.extractAndCapture(urlStr: s)
            }
        }
    }

    @discardableResult
    private func extractAndCapture(urlStr: String) -> Bool {
        guard let token = match(in: urlStr, pattern: "access_token=([A-Za-z0-9._-]{10,})")
                ?? match(in: urlStr, pattern: "\"access_token\"\\s*:\\s*\"([A-Za-z0-9._-]{10,})") else { return false }
        let userId = match(in: urlStr, pattern: "user_id=(\\d+)")
            ?? match(in: urlStr, pattern: "\"user_id\"\\s*:\\s*\"(\\d+)\"") ?? ""
        captureToken(token: token, userId: userId)
        return true
    }

    private func match(in s: String, pattern: String) -> String? {
        guard let re = try? NSRegularExpression(pattern: pattern) else { return nil }
        let range = NSRange(s.startIndex..., in: s)
        guard let m = re.firstMatch(in: s, range: range), m.numberOfRanges > 1,
              let r = Range(m.range(at: 1), in: s) else { return nil }
        return String(s[r])
    }

    private func oauthError(in urlStr: String) -> String? {
        guard urlStr.contains("oauth.vk.com") else { return nil }
        if let d = match(in: urlStr, pattern: "error_description=([^&\\s\"']+)") {
            return d.removingPercentEncoding ?? d
        }
        if match(in: urlStr, pattern: "[?&#]error=") != nil {
            return "VK отклонил доступ. Попробуй вставить токен вручную в Настройках."
        }
        return nil
    }

    private func captureToken(token: String, userId: String) {
        let js = """
        (function(){
          try{
            if(window.firmy && window.firmy.setVKCredentials){
              window.firmy.setVKCredentials(\(jsonString(token)), \(jsonString(userId)));
            }
            if(window.__firmyVkAuthResolve){
              try{ window.__firmyVkAuthResolve({ok:true, token:\(jsonString(token)), userId:\(jsonString(userId))}); }catch(e){}
              window.__firmyVkAuthResolve = null;
            }
          }catch(e){ console.error(e); }
        })();
        """
        DispatchQueue.main.async {
            self.authResolved = true
            self.mainWebView?.evaluateJavaScript(js, completionHandler: nil)
            self.showAuth = false
        }
    }

    private func failAuth(_ message: String) {
        DispatchQueue.main.async {
            guard !self.authResolved else { return }
            self.authResolved = true
            let js = "if(window.__firmyVkAuthResolve){try{window.__firmyVkAuthResolve({ok:false, error:\(self.jsonString(message))});}catch(e){} window.__firmyVkAuthResolve=null;}"
            self.mainWebView?.evaluateJavaScript(js, completionHandler: nil)
            self.showAuth = false
        }
    }

    /// Called when the auth sheet is dismissed (Закрыть / swipe down / after capture).
    func authSheetDismissed() {
        if !authResolved {
            authResolved = true
            let js = "if(window.__firmyVkAuthResolve){try{window.__firmyVkAuthResolve({ok:false, error:'Вход отменён'});}catch(e){} window.__firmyVkAuthResolve=null;}"
            DispatchQueue.main.async { self.mainWebView?.evaluateJavaScript(js, completionHandler: nil) }
        }
        authWebView = nil
        pendingAuthURL = nil
        authError = nil
    }

    /// «Готово» in the sheet: scan the current page for the token before closing.
    func finishAuthManual() {
        guard let wv = authWebView else {
            failAuth("Токен не найден. Пройди вход в VK до конца.")
            return
        }
        let js = "(function(){try{return String(location.href||'')+'\\n'+String(document.body?(document.body.innerText||document.body.textContent||''):'');}catch(e){return String(location.href||'');}})()"
        wv.evaluateJavaScript(js) { result, _ in
            let s = (result as? String) ?? (wv.url?.absoluteString ?? "")
            if !self.extractAndCapture(urlStr: s) {
                self.failAuth("Токен не найден. Пройди вход в VK до конца и нажми «Готово».")
            }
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
                if let err = model.authError {
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: "exclamationmark.triangle.fill")
                        Text(err).font(.footnote).fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                    }
                    .foregroundColor(.white)
                    .padding(10)
                    .background(Color(red: 0.85, green: 0.22, blue: 0.22).opacity(0.95))
                    .cornerRadius(12)
                    .padding(.horizontal, 10)
                    .padding(.top, 8)
                }
                if let url = model.pendingAuthURL {
                    AuthWebView(model: model, url: url)
                        .id(model.authSessionID)
                        .ignoresSafeArea(edges: .bottom)
                } else {
                    Spacer()
                    Text("Нет URL авторизации").foregroundColor(.white)
                    Spacer()
                }
            }
            .navigationTitle("Вход в VK")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Закрыть") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button { model.finishAuthManual() } label: {
                        Text("Готово").bold()
                    }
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
