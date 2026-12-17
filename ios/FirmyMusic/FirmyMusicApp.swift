import SwiftUI
import UIKit

/// Диагностика вылетов: ловит НЕобработанные ObjC-исключения
/// (NSInternalInconsistencyException и т.п. — именно так падают
/// WKWebView/SwiftUI-ошибки презентации), сохраняет причину в UserDefaults
/// и показывает её в приложении при СЛЕДУЮЩЕМ запуске. Так мы получаем
/// реальную причину вылета прямо с устройства без логов.
enum CrashForensics {
    static let key = "firmyLastCrashNote"
    private static var installed = false

    static func install() {
        guard !installed else { return }
        installed = true
        NSSetUncaughtExceptionHandler { exception in
            let top = exception.callStackSymbols.prefix(8).joined(separator: " ⏎ ")
            let note = "\(exception.name.rawValue): \(exception.reason ?? "без описания")\n\(top)"
            // Только UserDefaults — без аллокаций тяжёлых структур.
            UserDefaults.standard.set(note, forKey: key)
        }
    }

    /// Возвращает сохранённую причину прошлого вылета (и удаляет её).
    static func consumeNote() -> String? {
        guard let note = UserDefaults.standard.string(forKey: key) else { return nil }
        UserDefaults.standard.removeObject(forKey: key)
        return note
    }
}

@main
struct FirmyMusicApp: App {
    init() {
        CrashForensics.install()
    }

    var body: some Scene {
        WindowGroup {
            ContentView()
                .preferredColorScheme(.dark)
        }
    }
}
