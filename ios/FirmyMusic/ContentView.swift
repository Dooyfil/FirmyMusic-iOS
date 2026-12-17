import SwiftUI
import WebKit
import UIKit

struct ContentView: View {
    @StateObject private var model = WebPlayerModel()
    @State private var showSplash = true

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            WebPlayerView(model: model)
                .ignoresSafeArea(edges: .bottom)
            if showSplash {
                VersionSplash()
                    .transition(.opacity)
                    .zIndex(999)
            }
        }
        .onAppear {
            // Нативный сплэш виден ВСЕГДА, даже если WebView показывает что угодно.
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.7) {
                withAnimation(.easeOut(duration: 0.45)) { showSplash = false }
            }
            // Если прошлый запуск упал — показываем причину (диагностика вылетов).
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.6) {
                guard let top = WebPlayerModel.topViewController(),
                      top.presentedViewController == nil,
                      let note = CrashForensics.consumeNote() else { return }
                let alert = UIAlertController(
                    title: "Приложение аварийно завершилось в прошлый раз",
                    message: note,
                    preferredStyle: .alert)
                alert.addAction(UIAlertAction(title: "Спасибо, отправлю разработчику", style: .default))
                top.present(alert, animated: true)
            }
        }
        .fullScreenCover(isPresented: $model.showAuth, onDismiss: { model.authFlowDismissed() }) {
            VKAuthView(model: model)
                .preferredColorScheme(.dark)
        }
    }
}

/// Нативное доказательство версии: читает CFBundleShortVersionString/CFBundleVersion
/// напрямую из Info.plist бинарника. Если вы видите НЕ «4.3 (11)» — на телефоне
/// старое приложение, никакой WebView тут ни при чём.
struct VersionSplash: View {
    private var shortVer: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
    }
    private var build: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"
    }

    var body: some View {
        ZStack {
            LinearGradient(colors: [Color(red: 0.02, green: 0.03, blue: 0.06),
                                    Color(red: 0.04, green: 0.05, blue: 0.10)],
                           startPoint: .top, endPoint: .bottom)
                .ignoresSafeArea()
            VStack(spacing: 14) {
                RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .fill(LinearGradient(colors: [Color(red: 0.55, green: 0.64, blue: 1.0),
                                                  Color(red: 0.37, green: 0.90, blue: 1.0)],
                                         startPoint: .topLeading, endPoint: .bottomTrailing))
                    .frame(width: 86, height: 86)
                    .overlay(
                        Image(systemName: "waveform")
                            .font(.system(size: 40, weight: .bold))
                            .foregroundColor(Color(red: 0.03, green: 0.03, blue: 0.06))
                    )
                    .shadow(color: Color(red: 0.37, green: 0.90, blue: 1.0).opacity(0.55), radius: 24)
                Text("FirmyMusic")
                    .font(.system(size: 26, weight: .heavy))
                    .foregroundColor(.white)
                Text("\(shortVer) · build \(build)")
                    .font(.system(size: 14, weight: .semibold, design: .monospaced))
                    .foregroundColor(Color(red: 0.37, green: 0.90, blue: 1.0))
                // Разрядка вручную: .tracking() — iOS 16+, а таргет 15.0.
                Text("L I Q U I D   G L A S S")
                    .font(.system(size: 10, weight: .bold, design: .monospaced))
                    .foregroundColor(.white.opacity(0.45))
            }
        }
    }
}

final class WebPlayerModel: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    @Published var showAuth = false
    @Published var authError: String?
    @Published var authPhase: String = ""
    @Published var authSessionID = 0
    @Published var manualBindError: String?
    var authWebView: WKWebView?
    var pendingAuthURL: URL?
    weak var mainWebView: WKWebView?
    private var authResolved = false
    private var pendingFailMessage: String?
    private var authScanTimer: Timer?
    private var authWatchdog: DispatchWorkItem?

    private let kateUA = "KateMobileAndroid/56 lite-447 (Android 4.4.2; SDK 19; x86; unknown Android SDK built for x86; en)"
    private let vkAuthURL = "https://oauth.vk.com/authorize?client_id=2685278&display=mobile&redirect_uri=https://oauth.vk.com/blank.html&scope=audio,offline&response_type=token&v=5.131"

    private static var didWipeOldWebData = false
    private static var didReportBuildMismatch = false

    override init() {
        super.init()
        WebPlayerModel.wipeOldWebData()
    }

    /// Удаляет всё, что может хранить старый интерфейс:
    /// - папки Application Support/web-* (промежуточные копии старых сборок);
    /// - дисковый/памятный кэш WebKit (не трогает localStorage с токеном VK).
    private static func wipeOldWebData() {
        guard !didWipeOldWebData else { return }
        didWipeOldWebData = true
        let fm = FileManager.default
        if let support = try? fm.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                     appropriateFor: nil, create: true),
           let items = try? fm.contentsOfDirectory(at: support, includingPropertiesForKeys: nil) {
            for u in items where u.lastPathComponent.hasPrefix("web-") {
                try? fm.removeItem(at: u)
            }
        }
        // Только кэши: НЕ трогаем localStorage/Cookies (там токен VK и сессии).
        let types: Set<String> = [WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeMemoryCache,
                                  WKWebsiteDataTypeSessionStorage]
        WKWebsiteDataStore.default().removeData(ofTypes: types, modifiedSince: .distantPast) {}
    }

    /// Нативный алерт, если WebView отдал страницу не той сборки.
    func reportBuildMismatch(have: String, want: String) {
        guard !WebPlayerModel.didReportBuildMismatch else { return }
        WebPlayerModel.didReportBuildMismatch = true
        DispatchQueue.main.async {
            guard let top = WebPlayerModel.topViewController(),
                  top.viewIfLoaded?.window != nil,
                  !top.isBeingPresented, !top.isBeingDismissed else { return }
            let alert = UIAlertController(
                title: "Старая версия интерфейса",
                message: "Загружена страница сборки \(have.isEmpty ? "?" : have) вместо \(want). Это баг кэша старых версий. Нажми ОК, перезапусти приложение (свайп вверх и убери из фонов), а если повторится — удали приложение и переустанови свежий IPA.",
                preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "OK", style: .default))
            top.present(alert, animated: true)
        }
    }

    /// Верхний present-контроллер через сцены (устойчиво к iOS 15+).
    static func topViewController() -> UIViewController? {
        let window = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap { $0.windows }
            .first(where: { $0.isKeyWindow })
            ?? UIApplication.shared.windows.first(where: { $0.isKeyWindow })
        var top = window?.rootViewController
        while let presented = top?.presentedViewController { top = presented }
        return top
    }

    /// Native-driven page scan: works even if the injected user script fails.
    /// Текст ограничен 60k символов: regex по гигантскому body на главном
    /// потоке каждые 0.7с — реальный риск подвески/убийства процесса.
    private static let pageScanJS = "(function(){try{var t=String(document.body?(document.body.innerText||document.body.textContent||''):'');if(t.length>60000)t=t.slice(0,60000);return String(location.href||'')+'\\n'+t;}catch(e){return String(location.href||'');}})()"

    /// Injected into the auth webview: fast token capture from URL or visible text.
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
            post({type:'vkAuthError', message:'VK временно ограничил вход («слишком много попыток»). Подожди 15–60 минут или вставь токен вручную.'});
            return;
          }
        }
      }
      setInterval(scan, 250);
      scan();
    })();
    """

    // MARK: - Main webview (app)

    func makeMainWebView() -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        let ucc = WKUserContentController()
        ucc.add(self, name: "native")
        // Зеркало настроек/токена VK из UserDefaults: страница читает его как
        // fallback, если localStorage недоступен (страховка для loadHTMLString).
        let nativeStore = UserDefaults.standard.dictionary(forKey: "firmyStore") as? [String:String] ?? [:]
        let nativeStoreLit = (JSONSerialization.isValidJSONObject(nativeStore)
            ? try? JSONSerialization.data(withJSONObject: nativeStore, options: [.sortedKeys])
            : nil)
            .flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        let shim = WKUserScript(source: """
        window.__firmyNativeStore = \(nativeStoreLit);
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
          },
          openExternal: function(url) {
            try{ window.webkit.messageHandlers.native.postMessage({type:'openExternal', url:url}); }catch(e){}
          },
          clipboardGet: function() {
            return new Promise(function(resolve){
              window.__firmyClipboardResolve = resolve;
              try{ window.webkit.messageHandlers.native.postMessage({type:'clipboardGet'}); }
              catch(e){ window.__firmyClipboardResolve = null; resolve(''); }
              setTimeout(function(){ if(window.__firmyClipboardResolve===resolve){ window.__firmyClipboardResolve=null; resolve(''); } }, 8000);
            });
          },
          storageSet: function(key, value) {
            try{ window.webkit.messageHandlers.native.postMessage({type:'storageSet', key:String(key), value:String(value)}); }catch(e){}
          }
        };
        """, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        ucc.addUserScript(shim)
        // Диагностика старого кэша: сверяем data-build страницы с номером сборки.
        // Если не совпадает — красный баннер прямо в WebView (значит, отданы старые файлы).
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"
        let buildCheck = WKUserScript(source: """
        document.addEventListener('DOMContentLoaded', function(){
          try{
            var want = "\(build)";
            var have = document.documentElement.getAttribute('data-build') || '';
            if(have !== want){
              try{ window.webkit.messageHandlers.native.postMessage({type:'buildMismatch', have:have, want:want}); }catch(e){}
              var d = document.createElement('div');
              d.textContent = '⚠ СТАРЫЙ КЭШ: страница сборки ' + (have||'?') + ' вместо ' + want + '. Удали приложение и переустанови.';
              d.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483647;background:#c62828;color:#fff;padding:26px 12px 10px;font:600 13px -apple-system,sans-serif;text-align:center';
              document.documentElement.appendChild(d);
            }
          }catch(e){}
        });
        """, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        ucc.addUserScript(buildCheck)
        config.userContentController = ucc

        let wv = WKWebView(frame: .zero, configuration: config)
        wv.navigationDelegate = self
        wv.uiDelegate = self
        wv.isOpaque = false
        wv.backgroundColor = .black
        wv.scrollView.backgroundColor = .black
        wv.scrollView.contentInsetAdjustmentBehavior = .never
        mainWebView = wv

        // 1) ПРЕФЕРЕТ: самодостаточный embedded.html (весь CSS/JS внутри файла).
        //    loadHTMLString не делает НИ ОДНОГО file-запроса — WKWebView физически
        //    не может отдать старые файлы из кэша. Это ломает причину бага
        //    «версия новая, а интерфейс старый».
        if let embedded = Bundle.main.url(forResource: "embedded", withExtension: "html", subdirectory: "app"),
           let html = try? String(contentsOf: embedded, encoding: .utf8) {
            wv.loadHTMLString(html, baseURL: embedded.deletingLastPathComponent())
        } else if let url = WebPlayerModel.stampedWebIndex() {
            // 2) Запасной вариант: файлы из папки с номером сборки.
            let req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
            wv.loadFileRequest(req, allowingReadAccessTo: url.deletingLastPathComponent())
        } else if let url = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "app") {
            let req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
            wv.loadFileRequest(req, allowingReadAccessTo: url.deletingLastPathComponent())
        }
        return wv
    }

    /// Copies bundle `app/` into `Application Support/web-<build>/` and returns
    /// the stamped index.html URL. Fresh URL per build = no stale WebKit cache.
    /// Falls back to nil (bundle load) if the copy fails.
    private static func stampedWebIndex() -> URL? {
        guard let bundleIndex = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "app") else { return nil }
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "0"
        let fm = FileManager.default
        guard let support = try? fm.url(for: .applicationSupportDirectory,
                                        in: .userDomainMask,
                                        appropriateFor: nil,
                                        create: true) else { return nil }
        let dir = support.appendingPathComponent("web-\(build)", isDirectory: true)
        let destIndex = dir.appendingPathComponent("index.html")
        if fm.fileExists(atPath: destIndex.path) { return destIndex }
        // Drop folders of older builds to save space.
        if let items = try? fm.contentsOfDirectory(at: support, includingPropertiesForKeys: nil) {
            for u in items where u.lastPathComponent.hasPrefix("web-") && u.lastPathComponent != dir.lastPathComponent {
                try? fm.removeItem(at: u)
            }
        }
        let src = bundleIndex.deletingLastPathComponent()
        do {
            if fm.fileExists(atPath: dir.path) { try fm.removeItem(at: dir) }
            try fm.copyItem(at: src, to: dir)
        } catch {
            return nil // fallback: load from bundle
        }
        return fm.fileExists(atPath: destIndex.path) ? destIndex : nil
    }

    func makeAuthWebView(url: URL) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        let ucc = WKUserContentController()
        ucc.add(self, name: "native")
        ucc.addUserScript(WKUserScript(source: authPoller, injectionTime: .atDocumentStart, forMainFrameOnly: true))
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
                    self.pendingFailMessage = nil
                    self.authError = nil
                    self.manualBindError = nil
                    self.authPhase = "Открываю VK…"
                    self.authSessionID += 1
                    self.pendingAuthURL = url
                    self.showAuth = true
                    self.startAuthTimers()
                }
            } else {
                // Ссылка битая: иначе JS-промис loginVK никогда не вернётся
                // и кнопка входа останется заблокированной навсегда.
                DispatchQueue.main.async {
                    self.resolvePendingAuth(ok: false, error: "Некорректная ссылка авторизации VK")
                }
            }
        case "openExternal":
            if let s = body["url"] as? String { openExternal(s) }
        case "storageSet":
            if let k = body["key"] as? String, let v = body["value"] as? String {
                var d = UserDefaults.standard.dictionary(forKey: "firmyStore") as? [String:String] ?? [:]
                d[k] = v
                UserDefaults.standard.set(d, forKey: "firmyStore")
            }
        case "clipboardGet":
            let clip = UIPasteboard.general.string ?? ""
            DispatchQueue.main.async {
                let js = "if(window.__firmyClipboardResolve){try{window.__firmyClipboardResolve(\(self.jsonString(clip)));}catch(e){} window.__firmyClipboardResolve=null;}"
                self.mainWebView?.evaluateJavaScript(js, completionHandler: nil)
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
        case "buildMismatch":
            let have = body["have"] as? String ?? ""
            let want = body["want"] as? String ?? ""
            reportBuildMismatch(have: have, want: want)
        default:
            break
        }
    }

    // MARK: - Auth helpers

    func openExternal(_ s: String) {
        if let u = URL(string: s) {
            DispatchQueue.main.async { UIApplication.shared.open(u) }
        }
    }

    func openVKInSafari() { openExternal(vkAuthURL) }

    func retryAuth() {
        authError = nil
        pendingFailMessage = nil
        manualBindError = nil
        authResolved = false
        authPhase = "Загружаю VK…"
        startAuthTimers()
        if let wv = authWebView, let u = pendingAuthURL {
            wv.load(URLRequest(url: u))
        } else {
            failAuth("Окно VK не открылось. Попробуй ещё раз или вставь токен вручную.")
        }
    }

    private func startAuthTimers() {
        stopAuthTimers()
        // Native-driven scan every 0.7s: catches the token even if the user script
        // was not injected or navigation delegates never fire.
        let t = Timer(timeInterval: 0.7, repeats: true) { [weak self] _ in
            guard let self = self, let wv = self.authWebView,
                  self.showAuth, !self.authResolved else { return }
            wv.evaluateJavaScript(WebPlayerModel.pageScanJS) { result, _ in
                if let s = result as? String { _ = self.extractAndCapture(urlStr: s) }
            }
        }
        RunLoop.main.add(t, forMode: .common)
        authScanTimer = t
        // Watchdog: never leave the user staring at an endless spinner.
        let w = DispatchWorkItem { [weak self] in
            guard let self = self, self.showAuth, !self.authResolved, self.authError == nil else { return }
            self.failAuth("VK не отвечает. Нажми «Повторить», открой VK в Safari или вставь токен вручную.")
        }
        authWatchdog = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 12, execute: w)
        // If the sheet never produced a webview, don't spin forever.
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in
            guard let self = self, self.showAuth, !self.authResolved, self.authError == nil, self.authWebView == nil else { return }
            self.failAuth("Окно VK не открылось. Нажми «Повторить» или вставь токен вручную.")
        }
    }

    private func stopAuthTimers() {
        authScanTimer?.invalidate(); authScanTimer = nil
        authWatchdog?.cancel(); authWatchdog = nil
    }

    /// «Готово»: scan the current page for the token before closing.
    func finishAuthManual() {
        guard let wv = authWebView else {
            failAuth("Токен не найден. Пройди вход в VK до конца.")
            return
        }
        wv.evaluateJavaScript(WebPlayerModel.pageScanJS) { result, _ in
            let s = (result as? String) ?? (wv.url?.absoluteString ?? "")
            if !self.extractAndCapture(urlStr: s) {
                self.failAuth("Токен не найден. Пройди вход в VK до конца и нажми «Готово», либо вставь токен вручную.")
            }
        }
    }

    /// Manual native token entry (works even if the webview is completely broken).
    func manualBind(token raw: String) {
        let t = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { manualBindError = "Вставь access_token или полную ссылку"; return }
        guard let (token, uid) = findToken(in: t, allowRaw: true) else {
            manualBindError = "Не похоже на токен VK. Вставь ссылку целиком (в ней будет access_token=...)."
            return
        }
        manualBindError = nil
        captureToken(token: token, userId: uid)
    }

    // MARK: - Native fetch bridge (CORS-free VK API access)

    private func handleFetch(body: [String: Any], to webView: WKWebView?) {
        let id = body["id"] as? String ?? ""
        guard let urlStr = body["url"] as? String, let url = URL(string: urlStr),
              let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http" else {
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
        let task = URLSession.shared.dataTask(with: req) { [weak self] data, response, error in
            autoreleasepool {
                guard let self = self else { return }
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
        }
        task.resume()
    }

    private func sendFetch(id: String, ok: Bool, status: Int = 0, text: String = "", error: String? = nil, to webView: WKWebView?) {
        var payload: [String: Any] = ["ok": ok]
        payload["status"] = status
        if ok { payload["text"] = text } else { payload["error"] = error ?? "Ошибка сети" }
        // isValidJSONObject ДО сериализации: JSONSerialization бросает
        // NSException (его не ловит try?) на невалидных типах — страховка.
        guard JSONSerialization.isValidJSONObject(payload),
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        let js = "window.__firmyResolveFetch && window.__firmyResolveFetch(\(jsonString(id)), \(json));"
        DispatchQueue.main.async {
            (webView ?? self.mainWebView)?.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    // MARK: - WKUIDelegate: нативные JS-диалоги

    // ВАЖНО: без этих методов alert()/confirm()/prompt() в WKWebView молча
    // возвращают null — это ломало вход по токену и диалоги плейлистов.
    // Теперь они показываются нативно и работают по-настоящему.
    // completionHandler ВЫЗЫВАЕТСЯ РОВНО ОДИН РАЗ в каждой ветке.
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        DispatchQueue.main.async {
            guard let top = WebPlayerModel.topViewController(),
                  top.viewIfLoaded?.window != nil, !top.isBeingPresented, !top.isBeingDismissed else {
                completionHandler(); return
            }
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
            top.present(alert, animated: true)
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        DispatchQueue.main.async {
            guard let top = WebPlayerModel.topViewController(),
                  top.viewIfLoaded?.window != nil, !top.isBeingPresented, !top.isBeingDismissed else {
                completionHandler(false); return
            }
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "Отмена", style: .cancel) { _ in completionHandler(false) })
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
            top.present(alert, animated: true)
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
                 defaultText: String?, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (String?) -> Void) {
        DispatchQueue.main.async {
            guard let top = WebPlayerModel.topViewController(),
                  top.viewIfLoaded?.window != nil, !top.isBeingPresented, !top.isBeingDismissed else {
                completionHandler(nil); return
            }
            let alert = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
            alert.addTextField { tf in tf.text = defaultText }
            alert.addAction(UIAlertAction(title: "Отмена", style: .cancel) { _ in completionHandler(nil) })
            alert.addAction(UIAlertAction(title: "OK", style: .default) { [weak alert] _ in
                completionHandler(alert?.textFields?.first?.text)
            })
            top.present(alert, animated: true)
        }
    }

    /// window.open() в WKWebView: создаём окно НЕ будем (возвращаем nil) —
    /// явное поведение вместо угадывания со стороны WebKit.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        return nil
    }

    /// Процесс страницы умер (WebKit) — перезагружаем главный экран,
    /// иначе приложение остаётся с «мёртвым» WebView и выглядит как вылет.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === mainWebView else { return }
        if let embedded = Bundle.main.url(forResource: "embedded", withExtension: "html", subdirectory: "app"),
           let html = try? String(contentsOf: embedded, encoding: .utf8) {
            webView.loadHTMLString(html, baseURL: embedded.deletingLastPathComponent())
        } else if let url = WebPlayerModel.stampedWebIndex() {
            webView.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData))
        }
    }

    // MARK: - VK token capture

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

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        guard webView === authWebView else { return }
        DispatchQueue.main.async {
            if self.authError == nil { self.authPhase = "Загружаю VK…" }
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === authWebView else { return }
        DispatchQueue.main.async {
            if self.authError == nil { self.authPhase = "Войди в аккаунт VK и нажми «Разрешить»" }
        }
        webView.evaluateJavaScript(WebPlayerModel.pageScanJS) { result, _ in
            if let s = result as? String { _ = self.extractAndCapture(urlStr: s) }
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        guard webView === authWebView else { return }
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
        failAuth("VK не загрузился: \(error.localizedDescription). Нажми «Повторить» или вставь токен вручную.")
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        guard webView === authWebView else { return }
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
        failAuth("Ошибка загрузки VK: \(error.localizedDescription)")
    }

    @discardableResult
    private func extractAndCapture(urlStr: String) -> Bool {
        guard let (token, uid) = findToken(in: urlStr, allowRaw: false) else { return false }
        captureToken(token: token, userId: uid)
        return true
    }

    /// Finds an access token in a URL / page text / pasted value.
    private func findToken(in s: String, allowRaw: Bool) -> (String, String)? {
        if let token = match(in: s, pattern: "access_token=([A-Za-z0-9._-]{10,})")
            ?? match(in: s, pattern: "\"access_token\"\\s*:\\s*\"([A-Za-z0-9._-]{10,})") {
            let uid = match(in: s, pattern: "user_id=(\\d+)")
                ?? match(in: s, pattern: "\"user_id\"\\s*:\\s*\"(\\d+)\"") ?? ""
            return (token, uid)
        }
        if allowRaw {
            let trimmed = s.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.range(of: "^[A-Za-z0-9._-]{20,}$", options: .regularExpression) != nil {
                return (trimmed, "")
            }
        }
        return nil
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
            return "VK отклонил доступ. Попробуй вставить токен вручную."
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
            self.stopAuthTimers()
            self.authResolved = true
            self.authPhase = "Токен получен! Привязываю…"
            self.mainWebView?.evaluateJavaScript(js, completionHandler: nil)
            self.showAuth = false
        }
    }

    /// Keeps the auth screen open with a readable error + fallback buttons.
    private func failAuth(_ message: String) {
        DispatchQueue.main.async {
            self.stopAuthTimers()
            self.authError = message
            if self.pendingFailMessage == nil { self.pendingFailMessage = message }
            self.authPhase = ""
            // Release the JS promise right away so the app button never hangs.
            if !self.authResolved {
                self.authResolved = true
                self.resolvePendingAuth(ok: false, error: message)
            }
        }
    }

    /// Called when the auth screen is dismissed (Отмена / жест / после захвата токена).
    func authFlowDismissed() {
        stopAuthTimers()
        if !authResolved {
            authResolved = true
            let msg = pendingFailMessage ?? "Вход отменён"
            resolvePendingAuth(ok: false, error: msg)
        }
        authWebView = nil
        pendingAuthURL = nil
        authError = nil
        authPhase = ""
        pendingFailMessage = nil
        manualBindError = nil
    }

    private func resolvePendingAuth(ok: Bool, error: String?) {
        var payload = "{\"ok\":\(ok ? "true" : "false")"
        if let e = error, !ok { payload += ", error:\(jsonString(e))" }
        payload += "}"
        let js = "if(window.__firmyVkAuthResolve){try{window.__firmyVkAuthResolve(\(payload));}catch(e){} window.__firmyVkAuthResolve=null;}"
        DispatchQueue.main.async { self.mainWebView?.evaluateJavaScript(js, completionHandler: nil) }
    }

    private func jsonString(_ s: String) -> String {
        // КРИТИЧНО: NSJSONSerialization.data(withJSONObject:) БРОСАЕТ
        // NSException «Invalid top-level type in JSON write» на верхнеуровневой
        // строке, а try? ловит ТОЛЬКО Swift-ошибки — ObjC-исключение его
        // игнорирует и роняет приложение. Это и был вылет при входе: jsonString
        // вызывается в sendFetch при КАЖДОМ ответе fetch (проверка токена, поиск).
        // Решение: оборачиваем строку в массив — верхнеуровневый массив всегда
        // валиден, исключений нет, экранирование делает сам сериализатор.
        if let data = try? JSONSerialization.data(withJSONObject: [s], options: []),
           let arr = String(data: data, encoding: .utf8), arr.count >= 2 {
            return String(arr.dropFirst().dropLast()) // снимаем [ и ]
        }
        return "\"\""
    }
}

struct WebPlayerView: UIViewRepresentable {
    @ObservedObject var model: WebPlayerModel
    func makeUIView(context: Context) -> WKWebView { model.makeMainWebView() }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

struct AuthWebView: UIViewRepresentable {
    @ObservedObject var model: WebPlayerModel
    let url: URL
    func makeUIView(context: Context) -> WKWebView { model.makeAuthWebView(url: url) }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

// MARK: - Full-screen native VK auth UI

struct VKAuthView: View {
    @ObservedObject var model: WebPlayerModel
    @Environment(\.dismiss) private var dismiss
    @State private var showManual = false
    @State private var manualToken = ""

    var body: some View {
        VStack(spacing: 0) {
            // Header
            HStack {
                Button("Отмена") { dismiss() }
                    .foregroundColor(.white.opacity(0.85))
                Spacer()
                Text("Вход в VK")
                    .font(.headline)
                    .foregroundColor(.white)
                Spacer()
                Button {
                    model.finishAuthManual()
                } label: {
                    Text("Готово").font(.system(size: 17, weight: .semibold))
                }
                    .foregroundColor(.white)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .background(Color.white.opacity(0.06))

            // Phase / error
            if let err = model.authError {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: "exclamationmark.triangle.fill")
                        Text(err)
                            .font(.footnote)
                            .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                    }
                    HStack {
                        Spacer()
                        Button("Повторить") { model.retryAuth() }
                        Button("Открыть в Safari") { model.openVKInSafari() }
                    }
                    .font(.subheadline.weight(.semibold))
                    .tint(.white)
                }
                .foregroundColor(.white)
                .padding(10)
                .background(Color(red: 0.82, green: 0.20, blue: 0.20).opacity(0.95))
                .cornerRadius(12)
                .padding(.horizontal, 10)
                .padding(.top, 8)
            } else if !model.authPhase.isEmpty {
                HStack(spacing: 8) {
                    ProgressView()
                        .progressViewStyle(CircularProgressViewStyle(tint: .white))
                        .scaleEffect(0.75)
                    Text(model.authPhase)
                        .font(.footnote)
                }
                .foregroundColor(.white.opacity(0.85))
                .frame(maxWidth: .infinity)
                .padding(.vertical, 8)
            }

            // Webview
            if let url = model.pendingAuthURL {
                AuthWebView(model: model, url: url)
                    .id(model.authSessionID)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                Spacer()
                Text("Нет URL авторизации")
                    .foregroundColor(.white)
                Spacer()
            }

            // Manual token panel
            if showManual {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Вставь access_token или полную ссылку из адресной строки")
                        .font(.caption)
                        .foregroundColor(.white.opacity(0.7))
                    TextField("access_token или https://oauth.vk.com/...", text: $manualToken)
                        .textInputAutocapitalization(.never)
                        .disableAutocorrection(true)
                        .padding(10)
                        .background(Color.white.opacity(0.08))
                        .cornerRadius(10)
                        .foregroundColor(.white)
                    if let e = model.manualBindError {
                        Text(e)
                            .font(.caption)
                            .foregroundColor(.orange)
                    }
                    HStack {
                        Button {
                            if let s = UIPasteboard.general.string, !s.isEmpty { manualToken = s }
                        } label: {
                            Label("Из буфера", systemImage: "doc.on.clipboard")
                                .font(.subheadline.weight(.semibold))
                        }
                        .tint(.cyan)
                        Spacer()
                        Button {
                            model.manualBind(token: manualToken)
                        } label: {
                            Text("Привязать")
                                .font(.subheadline.weight(.bold))
                                .padding(.horizontal, 14)
                                .padding(.vertical, 8)
                        }
                        .tint(.yellow)
                    }
                }
                .padding(12)
                .background(Color.white.opacity(0.06))
                .cornerRadius(14)
                .padding(.horizontal, 10)
                .padding(.bottom, 4)
            }

            // Bottom fallback bar
            HStack(spacing: 10) {
                Button {
                    model.openVKInSafari()
                } label: {
                    Label("Открыть в Safari", systemImage: "safari")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                }
                .foregroundColor(.white)
                .background(.ultraThinMaterial, in: Capsule())

                Button {
                    withAnimation(.easeInOut(duration: 0.2)) { showManual.toggle() }
                } label: {
                    Label("Вставить токен", systemImage: "doc.on.clipboard")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                }
                .foregroundColor(.white)
                .background(.ultraThinMaterial, in: Capsule())
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 10)
        }
        .background(Color.black.ignoresSafeArea())
    }
}
