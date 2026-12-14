# FirmyMusic iOS

Отдельная мобильная версия плеера **FirmyPower** для iPhone (оптимизировано под iPhone 12 mini).
ПК-версия FirmyPower не изменялась.

## Что внутри
- `app/` — мобильный плеер (тот же движок плеера/EQ/тексты/очередь, UI под телефон)
- `ios/` — Xcode-проект (SwiftUI + WKWebView), оборачивает `app/` в iOS-приложение
- `.github/workflows/ios.yml` — GitHub Actions сборка unsigned `.ipa`

## Функции
- Подключение VK (OAuth / токен)
- Поиск VK, «Мои треки», рекомендации / «Моя волна»
- Плейлисты (локально на устройстве), очередь
- Play/Pause/Next/Prev/перемотка/громкость/скорость/shuffle/repeat
- Эквалайзер (пресеты + ручная настройка)
- Текст песни (поиск/синхронизация)
- Добавление аудио по ссылке / из файлов

## Где будет лежать `.ipa`
### Вариант A — GitHub Actions (без Mac)
1. Залить эту папку в GitHub-репозиторий (ветка `main`/`master`).
2. Открыть вкладку **Actions** → workflow **Build iOS IPA** → **Run workflow**.
3. После сборки скачать артефакт **FirmyMusic-unsigned-ipa**.
4. Внутри артефакта будет файл: **`FirmyMusic-unsigned.ipa`**.

> Это unsigned IPA (без подписи). На iPhone 12 mini его нужно подписать при установке.

### Вариант B — Локальная сборка на Mac (Xcode)
- Открыть `ios/FirmyMusic.xcodeproj`
- Signing & Capabilities: выбрать свой Team / Bundle ID
- Product → Archive → Distribute App → получить `.ipa`
- Экспортированный `.ipa` будет в папке, которую выберет Xcode при экспорте (обычно `~/Desktop/...` или указанная папка).

## Как установить без Mac (Windows)
1. Скачать `FirmyMusic-unsigned.ipa` из GitHub Actions.
2. Установить **Sideloadly** (Windows) или **AltStore**.
3. Подключить iPhone 12 mini кабелем, войти Apple ID в Sideloadly.
4. Выбрать `FirmyMusic-unsigned.ipa` и нажать Install (Sideloadly сам подпишет под твоим Apple ID).
5. На iPhone: Настройки → Основные → VPN и управление устройством → доверить профилю разработчика.

Примечание: бесплатная подпись Apple ID обычно действует 7 дней (потом переустановить). С платным Apple Developer — дольше/через TestFlight.

## VK вход
- Кнопка «Войти в VK» откроет OAuth. После входа токен подхватится приложением.
- Если нужно вручную: вставь `access_token` в Настройках.

## Важно
- Это отдельный проект, ПК-версия FirmyPower не затронута.
- Для настоящего iOS `.ipa` сборка выполняется на macOS (локально или GitHub Actions runner). 

## Что нужно от тебя (GitHub способ)
- Доступ к GitHub-репозиторию (или создать пустой репозиторий и дать ссылку/доступ).
- Я подготовил проект полностью; осталось загрузить его в GitHub и запустить workflow.
