# P2P Мост (Web / Render <-> Android)

Единый сервис сигналинга (Node.js + Express + WebSocket) и веб-клиент для рабочего ПК (Chrome / Edge без прав администратора) для прямой двусторонней передачи файлов объёмом до **15 ГБ** между Android-смартфоном и ПК по протоколу WebRTC (`RTCDataChannel`).

Файлы передаются **напрямую между устройствами** (или через ваш TURN-релей при жёстком корпоративном NAT) — через сервер Render проходят только лёгкие JSON-сообщения авторизации и сигналинга.

## Ключевые возможности

- **Строгий единый контракт `PROTOCOL.md`**: 24-байтный бинарный заголовок Big-Endian (`16B UUID + 8B uint64 byteOffset`), управляющие JSON-фреймы и контроль буфера (`1 MB / 256 KB`).
- **Файлы до 15 ГБ без переполнения RAM**:
  - Приём на диск через **File System Access API** (`showDirectoryPicker` для автосохранения или `showSaveFilePicker` с ручным подтверждением).
  - Докачка при обрыве (`resumeOffset`) с сохранением прогресса в `IndexedDB`.
  - Потоковый расчёт и проверка целостности **SHA-256** через WebAssembly (`hash-wasm`).
  - Резервное скачивание через `Blob` для файлов `< 200 МБ` в браузерах без File System Access API.
- **Устойчивость к Render Free Tier**:
  - Автоматический статус «Пробуждение сервера...» с повторными попытками при холодном старте.
  - WebSocket `ping/pong` каждые 25 секунд для поддержания активной сессии.
- **Индикация маршрута**: отображение статуса WebSocket и реального типа канала по `RTCPeerConnection.getStats()` (`Прямой P2P (безлимит)` vs `Через TURN-релей`).

## Локальный запуск

1. Установите зависимости:
   ```bash
   npm install
   ```
2. Запустите сервер разработки (Express + WebSocket + Vite на порту `3000`):
   ```bash
   npm run dev
   ```
   Локальный пароль по умолчанию (если не задана переменная `APP_PASSWORD`): `zxc1234zxc`.
3. Запуск тестов и проверки сборки:
   ```bash
   npm test
   npm run lint
   npm run build
   ```

## Переменные окружения

| Переменная | Обязательна | Описание |
| --- | --- | --- |
| `APP_PASSWORD` | Да (в prod) | Пароль доступа к веб-интерфейсу и WebSocket. Локальный fallback: `zxc1234zxc`. |
| `SESSION_SECRET` | Рекомендуется | Секрет для HMAC-SHA256 подписи сессионных токенов. Если не задан, генерируется в памяти. |
| `TURN_URLS` | Нет | URL TURN-сервера (или список через запятую), например `turn:turn.example.com:3478,turns:turn.example.com:5349`. |
| `TURN_USERNAME` | Нет | Имя пользователя TURN-сервера. |
| `TURN_CREDENTIAL` | Нет | Пароль / credential TURN-сервера. |
| `PORT` | Нет | Порт HTTP/WS сервера (по умолчанию `3000`, на Render задаётся автоматически). |

## Деплой на Render (Free Tier)

1. Загрузите репозиторий на GitHub/GitLab.
2. В панели Render выберите **New -> Blueprint** (файл `render.yaml` подхватится автоматически) либо создайте **Web Service**:
   - **Build Command**: `npm install --include=dev && npm run build`
   - **Start Command**: `npm start`
   - **Health Check Path**: `/api/health`
3. В разделе **Environment** задайте `APP_PASSWORD` (и при необходимости `TURN_URLS`, `TURN_USERNAME`, `TURN_CREDENTIAL`). `SESSION_SECRET` Render сгенерирует автоматически.
4. После деплоя откройте `https://<ваш-сервис>.onrender.com` в Chrome или Edge на рабочем ПК.
