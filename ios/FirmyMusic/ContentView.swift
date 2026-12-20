import SwiftUI
import WebKit
import UIKit
import AVFoundation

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
/// напрямую из Info.plist бинарника. Если вы видите НЕ «9.0 (37)» — на телефоне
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
        WebPlayerModel.startBackgroundAudio()
    }

    /// ФОНОВОЕ ВОСПРОИЗВЕДЕНИЕ: музыка продолжается при сворачивании
    /// приложения (свайп вверх) и при выключении/блокировке экрана.
    ///
    /// Почему без этого не работало: WKWebView сам по себе не удерживает
    /// фоновое время. iOS выделяет его только когда у приложения активна
    /// аудиосессия категории .playback (плюс UIBackgroundModes=audio в
    /// Info.plist — он уже включён). Без активной playback-сессии система
    /// приглушает WebView ровно в момент ухода приложения в фон/на экран
    /// блокировки — звук обрывается, даже если <audio> физически играет.
    private static var audioSessionStarted = false
    private static var bgTaskId: UIBackgroundTaskIdentifier = .invalid
    private static var pageSaysPlaying = false
    /// Пока страница говорит «играет», раз в 5с напоминаем системе playback-сессию:
    /// iOS может сама усыпить/переключить сессию (экран погас, звонок, Siri) —
    /// тогда звук в фоне пропадает, хотя <audio> крутит время дальше.
    private static var sessionKeepAlive: Timer?
    /// Слабая ссылка на основную WebView: статическим обработчикам системных
    /// событий нужно «толкнуть» состояние в страницу (уход/возврат в фон).
    private static weak var sharedWebView: WKWebView?

    /// Возвращает аудиосессию в категорию .playback.
    /// Ключ к фоновому звуку: без неё iOS не выделяет приложению фоновое
    /// время, и WKWebView глушится ровно в момент сворачивания приложения
    /// или выключения экрана — приходилось жать «играть» заново.
    static func activatePlaybackSession() {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playback, mode: .default, options: [.allowAirPlay])
            try session.setActive(true)
        } catch {
            bgNote("sessionErr: \(error.localizedDescription)")
        }
    }

    /// Пишет событие в лог страницы (window.__fmBgLog) — видно в диагностике
    /// приложения («Ещё → Диагностика»). Сообщения — без кавычек.
    static func bgNote(_ msg: String) {
        let js = "try{window.__fmBgNote&&window.__fmBgNote('\(msg)');}catch(e){}"
        DispatchQueue.main.async {
            WebPlayerModel.sharedWebView?.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    /// Страница сообщает, идёт ли воспроизведение (событие play/pause).
    static func setPlaying(_ on: Bool) {
        let was = pageSaysPlaying
        pageSaysPlaying = on
        if on && !was {
            activatePlaybackSession()
            startSessionKeepAlive()
            if UIApplication.shared.applicationState == .background { holdBackgroundTask() }
        } else if !on {
            stopSessionKeepAlive()
            releaseBackgroundTask()
        }
    }

    /// Периодически переподтверждает playback-сессию, пока играет музыка.
    /// Останавливается сама, когда страница перестаёт говорить «играет».
    private static func startSessionKeepAlive() {
        guard sessionKeepAlive == nil else { return }
        let t = Timer(timeInterval: 5.0, repeats: true) { timer in
            guard WebPlayerModel.pageSaysPlaying else {
                timer.invalidate(); WebPlayerModel.sessionKeepAlive = nil; return
            }
            WebPlayerModel.activatePlaybackSession()
        }
        sessionKeepAlive = t
        RunLoop.main.add(t, forMode: .common)
    }

    private static func stopSessionKeepAlive() {
        sessionKeepAlive?.invalidate()
        sessionKeepAlive = nil
    }

    /// Говорит странице, что приложение ушло в фон / вернулось.
    /// Нужно, потому что WKWebView не всегда меняет document.visibilityState,
    /// а без уведомления страница не переключает трек на «сырой» элемент и
    /// звук в фоне пропадает (см. music-player.js, swapToBg).
    private static func pushAppState(_ background: Bool) {
        let js = background
            ? "try{window.__fmOnAppBackground&&window.__fmOnAppBackground();}catch(e){}"
            : "try{window.__fmOnAppForeground&&window.__fmOnAppForeground();}catch(e){}"
        DispatchQueue.main.async {
            WebPlayerModel.sharedWebView?.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    /// Страховка на переход в фон: пока играет трек, не даём системе
    /// повесить приложение в первые секунды, пока audio-режим ещё не
    /// «подхватил» фоновое время.
    private static func holdBackgroundTask() {
        guard bgTaskId == .invalid else { return }
        bgTaskId = UIApplication.shared.beginBackgroundTask(withName: "FirmyPlayback") {
            releaseBackgroundTask()
        }
    }

    private static func releaseBackgroundTask() {
        guard bgTaskId != .invalid else { return }
        UIApplication.shared.endBackgroundTask(bgTaskId)
        bgTaskId = .invalid
    }

    private static func startBackgroundAudio() {
        guard !audioSessionStarted else { return }
        audioSessionStarted = true
        activatePlaybackSession()

        // iOS может деактивировать сессию сама: звонок, Siri, подключение
        // наушников, возврат из background. Возвращаем её в playback.
        let nc = NotificationCenter.default
        nc.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            activatePlaybackSession()
            bgNote("didBecomeActive")
            pushAppState(false) // страница: вернулись из фона → обратно на граф
        }
        // Экран гаснет / Control Center / звонок: сессию поднимаем ЗАРАНЕЕ —
        // play() в фоне iOS отклоняет, пока playback-сессия не активна.
        nc.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { _ in
            activatePlaybackSession()
            bgNote("willResignActive")
        }
        nc.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            activatePlaybackSession()
            bgNote("didEnterBackground")
            pushAppState(true) // страница: ушли в фон → трек на «сырой» элемент
            if pageSaysPlaying {
                holdBackgroundTask()
                startSessionKeepAlive() // страховка, если play/pause не пришёл
            }
        }
        // Блокировка экрана: приложение уходит в фон даже если WebKit не успел
        // сменить visibilityState — толкаем страницу в «фон» напрямую.
        nc.addObserver(forName: UIApplication.protectedDataWillBecomeUnavailableNotification, object: nil, queue: .main) { _ in
            activatePlaybackSession()
            bgNote("screenLocked")
            pushAppState(true)
            if pageSaysPlaying {
                holdBackgroundTask()
                startSessionKeepAlive()
            }
        }
        nc.addObserver(forName: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil, queue: .main) { _ in
            bgNote("screenUnlocked")
            pushAppState(false)
        }
        nc.addObserver(forName: UIApplication.willTerminateNotification, object: nil, queue: .main) { _ in
            releaseBackgroundTask()
        }
        // Система сбросила медиасервисы (жёсткий сброс аудио) — без
        // повторной активации сессии звук в фоне пропадает навсегда.
        nc.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main) { _ in
            audioSessionStarted = true
            activatePlaybackSession()
            bgNote("mediaServicesReset")
            if pageSaysPlaying { startSessionKeepAlive() }
        }
        nc.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { note in
            guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
            if type == .began {
                bgNote("interruptionBegan")
            } else {
                activatePlaybackSession()
                bgNote("interruptionEnded")
                // Возвращаем звук на странице: после звонка/Siri <audio>
                // остаётся на паузе, пока сама страница не получит толчок.
                DispatchQueue.main.async {
                    WebPlayerModel.sharedWebView?.evaluateJavaScript(
                        "try{window.__fmOnAudioInterruptionEnd&&window.__fmOnAudioInterruptionEnd();}catch(e){}",
                        completionHandler: nil)
                }
            }
        }
        // Прерывание на стороне наушников/CarPlay/Bluetooth: переподключаемся.
        nc.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { note in
            guard let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
                  let reason = AVAudioSession.RouteChangeReason(rawValue: raw),
                  reason == .oldDeviceUnavailable else { return }
            activatePlaybackSession()
            bgNote("routeChange")
        }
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
          // Лечение implicit-токена VK: Google checkin → FCM receipt → auth.refreshToken.
          // Возвращает {ok, token, log} или {ok:false, step, error}.
          vkBless: function(token) {
            return new Promise(function(resolve){
              var id = 'b' + Math.random().toString(36).slice(2) + Date.now();
              window.__firmyBless = window.__firmyBless || {};
              window.__firmyBless[id] = resolve;
              try{ window.webkit.messageHandlers.native.postMessage({type:'vkBless', token:String(token||''), rid:id}); }
              catch(e){ delete window.__firmyBless[id]; resolve({ok:false, step:'мост', error:String(e)}); }
              setTimeout(function(){
                if(window.__firmyBless && window.__firmyBless[id]){
                  delete window.__firmyBless[id];
                  resolve({ok:false, step:'таймаут', error:'Нативная часть не ответила за 40 с'});
                }
              }, 40000);
            });
          },
          // Вход по логину/паролю (Kate direct grant) — даёт токен с audio.* сразу.
          // Возвращает {ok, token, userId} или {ok:false, needCode|needCaptcha, error}.
          vkPasswordGrant: function(login, pass, code, captchaSid, captchaKey) {
            return new Promise(function(resolve){
              var id = 'p' + Math.random().toString(36).slice(2) + Date.now();
              window.__firmyPass = window.__firmyPass || {};
              window.__firmyPass[id] = resolve;
              try{ window.webkit.messageHandlers.native.postMessage({type:'vkPass', login:String(login||''), pass:String(pass||''), code:String(code||''), captchaSid:String(captchaSid||''), captchaKey:String(captchaKey||''), rid:id}); }
              catch(e){ delete window.__firmyPass[id]; resolve({ok:false, error:String(e)}); }
              setTimeout(function(){
                if(window.__firmyPass && window.__firmyPass[id]){
                  delete window.__firmyPass[id];
                  resolve({ok:false, error:'Нативная часть не ответила за 40 с'});
                }
              }, 40000);
            });
          },
          openExternal: function(url) {
            try{ window.webkit.messageHandlers.native.postMessage({type:'openExternal', url:url}); }catch(e){}
          },
          // ФОНОВОЕ ВОСПРОИЗВЕДЕНИЕ: страница сообщает нативной части, что
          // звук реально идёт. Только при активной playback-сессии iOS даёт
          // приложению фоновое время — иначе музыка рвётся при сворачивании
          // или выключении экрана.
          audioSession: function() {
            try{ window.webkit.messageHandlers.native.postMessage({type:'audioSession'}); }catch(e){}
          },
          audioPlaying: function(on) {
            try{ window.webkit.messageHandlers.native.postMessage({type:'audioPlaying', on: !!on}); }catch(e){}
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
        WebPlayerModel.sharedWebView = wv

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
                    // Чистим куки VK ПЕРЕД каждым входом: старая сессия веб-вью
                    // молча логинилась в удалённый/заблокированный аккаунт и
                    // выдавала мёртвый токен (жалоба 4.7) — теперь всегда свежий
                    // выбор аккаунта.
                    WebPlayerModel.clearVkCookies {
                        guard self.pendingAuthURL != nil else { return } // вход отменили, пока чистили
                        self.showAuth = true
                        self.startAuthTimers()
                    }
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
        case "audioSession":
            // Страница дала событие play — подтверждаем playback-сессию
            // прямо в момент старта звука (см. activatePlaybackSession).
            WebPlayerModel.activatePlaybackSession()
        case "audioPlaying":
            WebPlayerModel.setPlaying(body["on"] as? Bool ?? false)
        case "fetch":
            handleFetch(body: body, to: sender)
        case "vkBless":
            handleVkBless(body: body, to: sender)
        case "vkPass":
            handleVkPass(body: body, to: sender)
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
        // Watchdog ЗАГРУЗКИ страницы: 20 с без единой загрузки → ошибка.
        // Любая навигация сбрасывает таймер, didFinish снимает его совсем —
        // иначе он убивал вход посреди ввода пароля/2FA и выглядел как
        // «вечная загрузка» с бесконечным «Повторить» (жалоба 4.7).
        armAuthWatchdog()
        // If the sheet never produced a webview, don't spin forever.
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in
            guard let self = self, self.showAuth, !self.authResolved, self.authError == nil, self.authWebView == nil else { return }
            self.failAuth("Окно VK не открылось. Нажми «Повторить» или вставь токен вручную.")
        }
    }

    /// Таймер на загрузку страницы VK. Сбрасывается при каждой навигации
    /// (didStartProvisionalNavigation) и отменяется после успешной загрузки
    /// (didFinish) — пользователь может сколько угодно вводить пароль.
    private func armAuthWatchdog() {
        authWatchdog?.cancel()
        let w = DispatchWorkItem { [weak self] in
            guard let self = self, self.showAuth, !self.authResolved, self.authError == nil else { return }
            self.failAuth("VK не отвечает. Нажми «Повторить», открой VK в Safari или вставь токен вручную.")
        }
        authWatchdog = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 20, execute: w)
    }

    /// Удаляет куки vk.com/oauth.vk.com из общего хранилища WebView.
    /// completion вызывается ВСЕГДА (getAllFields — надёжный колбэк).
    static func clearVkCookies(completion: @escaping () -> Void) {
        let store = WKWebsiteDataStore.default()
        store.httpCookieStore.getAllCookies { cookies in
            for c in cookies where c.domain.contains("vk.com") {
                store.httpCookieStore.delete(c)
            }
            DispatchQueue.main.async { completion() }
        }
        // Данные сайтов VK (localStorage и пр.) чистим в фоне — вход от них не зависит.
        store.fetchDataRecords(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes()) { records in
            let vk = records.filter { $0.displayName.lowercased().contains("vk") }
            if !vk.isEmpty {
                store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), for: vk) {}
            }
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

    // MARK: - Лечение implicit-токена VK (audio.* → error 3)

    /// VK закрыла audio.* для implicit-токенов (oauth.vk.com/authorize) в 2024+:
    /// любой вызов audio.get/search/... возвращает error 3 «Unknown method passed»,
    /// хотя account.get и users.get работают. Обход — «благословление» токена:
    /// Google checkin → FCM-receipt → api.vk.com/method/auth.refreshToken.
    /// После этого тот же токен получает права audio, повторный вход не нужен.
    ///
    /// Всё здесь нативно, потому что checkin шлёт бинарный protobuf и отдаёт
    /// бинарный ответ ~100 КБ — через JS-мост (строки UTF-8) они портились бы.
    private static let checkinHex = """
    10001a2a312d3932396130646361306565653535353133323830313731613835
    383564613764636433373030663822e3010abf010a4567656e657269635f7838
    362f676f6f676c655f73646b5f7838362f67656e657269635f7838363a342e34
    2e322f4b4b2f333037393138333a656e672f746573742d6b657973120672616e
    6368751a0b67656e657269635f7838362a07756e6b6e6f776e320e616e64726f
    69642d676f6f676c654085b586064a0b67656e657269635f78383650135a1941
    6e64726f69642053444b206275696c7420666f72207838366207756e6b6e6f77
    6e6a0e676f6f676c655f73646b5f7838367000100032063331303236303a0633
    3130323630420b6d6f62696c653a4c54453a48003205656e5f555338f0b4dfa6
    b99ab8838e01520f3335383234303035313131313131305a006210416d657269
    63612f4e65775f596f726b70037a1c37315136526e3244445a6c317a50445661
    616545484974642b59673da00100b00100
    """
    private static let gcmUA = "Android-GCM/1.5 (generic_x86 KK)"

    private static func hexData(_ hex: String) -> Data? {
        let clean = hex.filter { $0.isHexDigit }
        guard clean.count % 2 == 0 else { return nil }
        var out = Data(capacity: clean.count / 2)
        var idx = clean.startIndex
        while idx < clean.endIndex {
            let next = clean.index(idx, offsetBy: 2)
            guard let b = UInt8(clean[idx..<next], radix: 16) else { return nil }
            out.append(b)
            idx = next
        }
        return out
    }

    /// Разбор CheckinResponse: поля 7 (android_id) и 8 (security_token), оба fixed64.
    private static func parseCheckin(_ data: Data) -> (id: String, token: String)? {
        let bytes = [UInt8](data)
        var p = 0
        func varint() -> UInt64? {
            var num: UInt64 = 0, shift: UInt64 = 0
            while p < bytes.count {
                let b = bytes[p]; p += 1
                num |= UInt64(b & 0x7f) << shift
                if b & 0x80 == 0 { return num }
                shift += 7
                if shift > 63 { return nil }
            }
            return nil
        }
        var id: String? = nil, token: String? = nil
        while p < bytes.count {
            guard let key = varint() else { return nil }
            switch Int(key & 7) {
            case 0:
                guard varint() != nil else { return nil }
            case 1:
                guard p + 8 <= bytes.count else { return nil }
                var v: UInt64 = 0
                for k in 0..<8 { v |= UInt64(bytes[p + k]) << (8 * k) }
                p += 8
                let field = Int(key >> 3)
                if field == 7 { id = String(v) } else if field == 8 { token = String(v) }
                if id != nil && token != nil { return (id!, token!) }
            case 2:
                guard let len = varint(), len <= UInt64(bytes.count), p + Int(len) <= bytes.count else { return nil }
                p += Int(len)
            case 5:
                guard p + 4 <= bytes.count else { return nil }
                p += 4
            default:
                return nil
            }
        }
        return nil
    }

    /// Полный цикл лечения. Работает в фоновой очереди, вызывает семафор —
    /// на главном потоке висеть не должна.
    static func blessVkToken(token: String, ua: String) -> [String: Any] {
        var log: [String] = []
        func fail(_ step: String, _ err: String) -> [String: Any] {
            log.append("✗ " + step + ": " + err)
            return ["ok": false, "step": step, "error": err, "log": log]
        }
        func syncRequest(_ url: URL, method: String, headers: [String: String], body: Data?) -> (Data?, Int, String?) {
            var req = URLRequest(url: url)
            req.timeoutInterval = 25
            req.httpMethod = method
            for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }
            req.httpBody = body
            let sem = DispatchSemaphore(value: 0)
            var out: (Data?, Int, String?) = (nil, 0, nil)
            URLSession.shared.dataTask(with: req) { data, resp, err in
                let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
                out = (data, status, err?.localizedDescription)
                sem.signal()
            }.resume()
            _ = sem.wait(timeout: .now() + 30)
            return out
        }

        guard !token.isEmpty else { return fail("токен", "нет токена VK") }
        guard let query = hexData(checkinHex) else { return fail("checkin", "не собрались байты protobuf") }

        // 1) Google checkin → android_id + security_token (сжатие не нужно: Google принимает сырой protobuf)
        let (cData, cStatus, cErr) = syncRequest(
            URL(string: "https://android.clients.google.com/checkin")!,
            method: "POST",
            headers: ["User-Agent": gcmUA, "Content-Type": "application/x-protobuffer"],
            body: query)
        guard cErr == nil, cStatus == 200, let cData = cData, !cData.isEmpty else {
            return fail("checkin", cErr ?? "HTTP \(cStatus)")
        }
        guard let auth = parseCheckin(cData) else { return fail("checkin", "не разобран ответ Google (\(cData.count) б)") }
        log.append("✓ checkin: android_id " + String(auth.id.prefix(6)) + "…")

        // 2) c2dm/register3 → FCM-receipt (без него VK не вернёт новый токен)
        let appidChars = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_-"
        let appid = String((0..<11).map { _ in appidChars.randomElement()! })
        let form: [String: String] = [
            "X-scope": "GCM", "X-osv": "23", "X-subtype": "54740537194", "X-app_ver": "460",
            "X-kid": "|ID|1|", "X-appid": appid, "X-gmsv": "200313005", "X-cliv": "iid-12211000",
            "X-app_ver_name": "56 lite", "X-X-kid": "|ID|1|", "X-subscription": "54740537194",
            "X-X-subscription": "54740537194", "X-X-subtype": "54740537194",
            "app": "com.perm.kate_new_6", "sender": "54740537194", "device": auth.id,
            "cert": "966882ba564c2619d55d0a9afd4327a38c327456", "app_ver": "460",
            "info": "U_ojcf1ahbQaUO6eTSP7b7WomakK_hY", "gcm_ver": "200313005",
            "plat": "0", "target_ver": "28",
        ]
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        let formStr = form.map { k, v in
            let ek = k.addingPercentEncoding(withAllowedCharacters: allowed) ?? k
            let ev = v.addingPercentEncoding(withAllowedCharacters: allowed) ?? v
            return ek + "=" + ev
        }.joined(separator: "&")
        let (rData, rStatus, rErr) = syncRequest(
            URL(string: "https://android.clients.google.com/c2dm/register3")!,
            method: "POST",
            headers: [
                "User-Agent": gcmUA,
                "Authorization": "AidLogin " + auth.id + ":" + auth.token,
                "Content-Type": "application/x-www-form-urlencoded",
            ],
            body: formStr.data(using: .utf8))
        guard rErr == nil, rStatus == 200, let rData = rData else { return fail("register3", rErr ?? "HTTP \(rStatus)") }
        let rText = String(data: rData, encoding: .ascii) ?? ""
        guard let markerRange = rText.range(of: "|ID|1|:") else { return fail("register3", String(rText.prefix(80))) }
        let receipt = String(rText[markerRange.upperBound...])
        guard !receipt.isEmpty, receipt != "PHONE_REGISTRATION_ERROR" else { return fail("register3", "Google не выдал receipt") }
        log.append("✓ FCM receipt: " + String(receipt.count) + " симв.")

        // 3) auth.refreshToken(receipt) → токен с правами audio
        var comps = URLComponents(string: "https://api.vk.com/method/auth.refreshToken")!
        comps.queryItems = [
            URLQueryItem(name: "access_token", value: token),
            URLQueryItem(name: "receipt", value: receipt),
            URLQueryItem(name: "v", value: "5.95"),
        ]
        guard let refreshURL = comps.url else { return fail("refreshToken", "не собрался URL") }
        let (vData, vStatus, vErr) = syncRequest(refreshURL, method: "GET",
                                                headers: ["User-Agent": ua], body: nil)
        guard vErr == nil, let vData = vData, let obj = (try? JSONSerialization.jsonObject(with: vData)) as? [String: Any] else {
            return fail("refreshToken", vErr ?? "не-JSON ответ VK (HTTP \(vStatus))")
        }
        if let err = obj["error"] as? [String: Any] {
            let code = err["error_code"] as? Int ?? 0
            let msg = err["error_msg"] as? String ?? "?"
            return fail("refreshToken", "VK error \(code): \(msg)")
        }
        guard let resp = obj["response"] as? [String: Any],
              let newToken = resp["token"] as? String, !newToken.isEmpty else {
            return fail("refreshToken", "VK не вернул токен")
        }
        if newToken == token { return fail("refreshToken", "VK вернул тот же токен — лечение не сработало") }
        log.append("✓ refreshToken: токен обновлён")
        return ["ok": true, "token": newToken, "log": log]
    }

    /// Вход по логину/паролю (Kate Mobile direct grant) — в 2025–2026 ЕДИНСТВЕННЫЙ
    /// способ получить токен с правами audio.*: grant_type=password с публичными
    /// ключами Kate Mobile (см. vkaudiotoken: supported_clients.KATE).
    /// OAuth-токены (окно/Safari/вручную) после auth.refreshToken audio.* больше
    /// не получают (VK error 3) — этот вход даёт рабочий токен сразу.
    /// 2FA: VK отвечает error=need_validation → UI просит код и повторяет с code=.
    /// Капча: VK отвечает error=need_captcha (+captcha_sid/captcha_img) → UI
    /// показывает картинку и повторяет с captcha_sid= + captcha_key=.
    /// Картинку качаем нативно (URL доступен только VK) и отдаём data-URL —
    /// webview в приложении может не грузить внешние изображения.
    static func fetchCaptchaImage(urlStr: String, ua: String) -> Data? {
        guard let url = URL(string: urlStr) else { return nil }
        var req = URLRequest(url: url)
        req.timeoutInterval = 15
        req.setValue(ua, forHTTPHeaderField: "User-Agent")
        let sem = DispatchSemaphore(value: 0)
        var out: (Data?, Int, String?) = (nil, 0, nil)
        URLSession.shared.dataTask(with: req) { data, resp, err in
            out = (data, (resp as? HTTPURLResponse)?.statusCode ?? 0, err?.localizedDescription)
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + 20)
        let (data, _, _) = out
        if let d = data, d.count > 0 { return d }
        return nil
    }
    static func captchaImageMime(data: Data) -> String {
        let png: [UInt8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]
        if data.count > 8, Array(data.prefix(8)) == png { return "image/png" }
        if data.count > 2, data[0] == 0xFF, data[1] == 0xD8 { return "image/jpeg" }
        return "image/png"
    }
    static func vkPasswordGrant(login: String, password: String, code: String,
                                captchaSid: String, captchaKey: String, ua: String) -> [String: Any] {
        guard !login.isEmpty, !password.isEmpty else {
            return ["ok": false, "error": "Введи логин и пароль VK"]
        }
        var comps = URLComponents(string: "https://oauth.vk.com/token")!
        var items = [
            URLQueryItem(name: "grant_type", value: "password"),
            URLQueryItem(name: "client_id", value: "2685278"),
            URLQueryItem(name: "client_secret", value: "lxhD8OD7dMsqtXIm5IUY"),
            URLQueryItem(name: "username", value: login),
            URLQueryItem(name: "password", value: password),
            URLQueryItem(name: "v", value: "5.95"),
            URLQueryItem(name: "lang", value: "en"),
            URLQueryItem(name: "scope", value: "audio,offline"),
        ]
        if !code.isEmpty {
            items.append(URLQueryItem(name: "code", value: code))
            items.append(URLQueryItem(name: "2fa_supported", value: "1"))
        }
        if !captchaSid.isEmpty {
            items.append(URLQueryItem(name: "captcha_sid", value: captchaSid))
            items.append(URLQueryItem(name: "captcha_key", value: captchaKey))
        }
        comps.queryItems = items
        guard let url = comps.url else { return ["ok": false, "error": "не собрался URL"] }
        var req = URLRequest(url: url)
        req.timeoutInterval = 30
        req.setValue(ua, forHTTPHeaderField: "User-Agent")
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        let sem = DispatchSemaphore(value: 0)
        var out: (Data?, Int, String?) = (nil, 0, nil)
        URLSession.shared.dataTask(with: req) { data, resp, err in
            out = (data, (resp as? HTTPURLResponse)?.statusCode ?? 0, err?.localizedDescription)
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + 35)
        let (data, status, netErr) = out
        if let netErr = netErr { return ["ok": false, "error": "Сеть: " + netErr] }
        guard let data = data, let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return ["ok": false, "error": "VK не ответил JSON (HTTP \(status))"]
        }
        if let err = obj["error"] as? String {
            let desc = (obj["error_description"] as? String) ?? ""
            if err == "need_validation" {
                return ["ok": false, "needCode": true,
                        "error": "VK запросил код подтверждения (2FA)"]
            }
            if err == "need_captcha" {
                // VK защищается капчей при подозрительной активности (новое
                // устройство/частые входы). Показываем картинку и повторяем
                // grant с captcha_sid + captcha_key — вход НЕ срываем.
                // Картинку качаем нативно и отдаём data-URL (webview
                // в приложении может не грузить внешние изображения).
                let sid = (obj["captcha_sid"] as? String) ?? ""
                let imgUrl = (obj["captcha_img"] as? String) ?? ""
                if let data = fetchCaptchaImage(urlStr: imgUrl, ua: ua) {
                    let mime = captchaImageMime(data: data)
                    let b64 = data.base64EncodedString(options: [])
                    return ["ok": false, "needCaptcha": true,
                            "captchaSid": sid,
                            "captchaImg": "data:" + mime + ";base64," + b64,
                            "error": "VK запросил капчу"]
                }
                return ["ok": false, "needCaptcha": true,
                        "captchaSid": sid,
                        "captchaImg": imgUrl,
                        "error": "VK запросил капчу"]
            }
            return ["ok": false, "error": (err + (desc.isEmpty ? "" : ": " + desc))]
        }
        guard let token = obj["access_token"] as? String, !token.isEmpty else {
            return ["ok": false, "error": "VK не вернул access_token"]
        }
        let uid = (obj["user_id"] as? Int).map(String.init)
            ?? (obj["user_id"] as? String) ?? ""
        return ["ok": true, "token": token, "userId": uid]
    }

    private func handleVkPass(body: [String: Any], to webView: WKWebView?) {
        let login = body["login"] as? String ?? ""
        let pass = body["pass"] as? String ?? ""
        let code = body["code"] as? String ?? ""
        let captchaSid = body["captchaSid"] as? String ?? ""
        let captchaKey = body["captchaKey"] as? String ?? ""
        let rid = body["rid"] as? String ?? ""
        DispatchQueue.global(qos: .userInitiated).async {
            let result = WebPlayerModel.vkPasswordGrant(login: login, password: pass, code: code,
                                                        captchaSid: captchaSid, captchaKey: captchaKey,
                                                        ua: self.kateUA)
            guard JSONSerialization.isValidJSONObject(result),
                  let data = try? JSONSerialization.data(withJSONObject: result),
                  let json = String(data: data, encoding: .utf8) else { return }
            let js = "window.__firmyPassResolve && window.__firmyPassResolve(\(self.jsonString(rid)), \(json));"
            DispatchQueue.main.async {
                (webView ?? self.mainWebView)?.evaluateJavaScript(js, completionHandler: nil)
            }
        }
    }

    private func handleVkBless(body: [String: Any], to webView: WKWebView?) {
        let token = body["token"] as? String ?? ""
        let rid = body["rid"] as? String ?? ""
        let ua = kateUA
        DispatchQueue.global(qos: .userInitiated).async {
            let result = WebPlayerModel.blessVkToken(token: token, ua: ua)
            let payload = result
            guard JSONSerialization.isValidJSONObject(payload),
                  let data = try? JSONSerialization.data(withJSONObject: payload),
                  let json = String(data: data, encoding: .utf8) else { return }
            let js = "window.__firmyResolveBless && window.__firmyResolveBless(\(self.jsonString(rid)), \(json));"
            DispatchQueue.main.async {
                (webView ?? self.mainWebView)?.evaluateJavaScript(js, completionHandler: nil)
            }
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
            if self.authError == nil {
                self.authPhase = "Загружаю VK…"
                // каждая новая навигация даёт странице свежие 20 с на загрузку
                if !self.authResolved { self.armAuthWatchdog() }
            }
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === authWebView else { return }
        DispatchQueue.main.async {
            // Страница загрузилась — watchdog снят: можно спокойно вводить
            // пароль/2FA сколько нужно, вход больше не убьют по таймеру.
            self.authWatchdog?.cancel()
            self.authWatchdog = nil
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
