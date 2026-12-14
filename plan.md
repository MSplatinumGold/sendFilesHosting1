# План разработки (plan.md)

## Этап 1. Контракт и управляющая документация
- [x] Сохранить `PROTOCOL.md` в корне проекта без изменений.
- [x] Создать `spec.md`, `plan.md`, `progress.md` и поддерживать актуальность.
- **Критерий готовности**: Все 4 markdown-файла созданы, архитектура и формат пакетов полностью согласованы с `PROTOCOL.md`.

## Этап 2. Инфраструктура, зависимости и конфигурация деплоя
- [x] Установить `ws`, `@types/ws`, `helmet`, `hash-wasm`, `vitest`.
- [x] Настроить `package.json` (`dev`, `build`, `start`, `test`, `lint`), `.env.example`, `metadata.json`, `render.yaml`, `README.md`.
- **Критерий готовности**: Все зависимости установлены, `render.yaml` и `.env.example` содержат все необходимые переменные (`APP_PASSWORD`, `SESSION_SECRET`, `TURN_URLS`, `TURN_USERNAME`, `TURN_CREDENTIAL`).

## Этап 3. Общий протокольный слой и Backend (Express + WebSocket)
- [x] Реализовать общий модуль протокола (`src/shared/protocol.ts`): типы JSON-сообщений `PROTOCOL.md`, сериализатор/парсер 24-байтного бинарного заголовка (UUID Big-Endian + `uint64` Big-Endian), расчёт смещений при докачке.
- [x] Реализовать серверный модуль (`server/app.ts` + точка входа `server.ts`):
  - `GET /api/health`, `POST /api/auth` (проверка `APP_PASSWORD`, HMAC-SHA256 токен, выдача `iceServers` с STUN + опциональным TURN).
  - WebSocket `/ws`: 10-сек таймаут `auth`, `ping`/`pong`, `pc:register`/`pc:list` для телефонов, маршрутизация `rtc:*` строго по `targetId`.
  - В dev-режиме подключение `vite.middlewares`, в prod-режиме раздача `dist/`.
- **Критерий готовности**: Сервер стартует на порту 3000, отвечает на HTTP/WS запросы строго по `PROTOCOL.md`.

## Этап 4. Тесты (Vitest)
- [x] Написать модульные тесты 24-байтного заголовка (включая смещения > 4 ГБ до 15 ГБ) и логики докачки (`resumeOffset` / чанки).
- [x] Написать интеграционные тесты сервера (авторизация, выдача TURN, WS auth таймаут, `ping/pong`, `pc:list`, маршрутизация `rtc:offer/answer/ice/hangup`).
- **Критерий готовности**: `npm test` проходит на 100%.

## Этап 5. Веб-клиент ПК (React + WebRTC + File System Access + hash-wasm)
- [x] Реализовать клиентскую инфраструктуру: `sessionStorage` для токена, `IndexedDB` для метаданных и хэндлов докачки, потоковое чтение/запись и `hash-wasm` SHA-256.
- [x] Реализовать WebRTC-менеджер (`RTCPeerConnection`, DataChannel `"file-transfer"`, backpressure `1MB/256KB`, `getStats()` для определения `Прямой P2P` vs `TURN-релей`).
- [x] Реализовать UI: экран пробуждения Render и входа, панель ПК («Имя этого ПК», статусы WS/WebRTC, папка автосохранения, светлая/тёмная тема), Drag & Drop отправка, очередь входящих/исходящих передач с прогрессом, скоростью, ETA, докачкой и `SHA-256 OK`.
- **Критерий готовности**: Полный рабочий UI без заглушек, совместимый с Chrome/Edge на ПК без админ-прав.

## Этап 6. Финальная проверка и полировка
- [x] Запустить `npm test`, `npm run lint`, `npm run build`.
- [x] Проверить запущенное приложение и обновить `progress.md`.
- **Критерий готовности**: Сборка и тесты проходят без ошибок, все пункты `progress.md` закрыты.

## Этап 7. Совместимость SCTP (32 КБ чанки) и диагностика зависания на 0%
- [x] Уточнить `PROTOCOL.md` §4.1 (по умолчанию `32768` байт, максимум `65536` байт).
- [x] Обновить `src/shared/protocol.ts`: `DEFAULT_CHUNK_SIZE = 32768`, `MAX_CHUNK_SIZE = 65536` при приёме/декодировании; ограничить исходящие чанки в `src/lib/p2pEngine.ts` до `32768`.
- [x] Внедрить булевый `sendControl`, логирование/диагностику `handleBinaryChunk`, детектор простоя >10 сек в карточке `TransferQueue.tsx` и вывод `msg.reason` при `file:cancel`.
- [x] Обновить `tests/protocol.test.ts`, `spec.md`, `progress.md` и подтвердить прохождение `npm test`, `npm run lint`, `npm run build`.
- **Критерий готовности**: Кадр `32768 + 24` байта укладывается в SCTP 64 КиБ, все тесты и сборка проходят без ошибок.

## Этап 8. Пакетная запись 1 МБ и устойчивость к кратковременному `disconnected`
- [x] Внедрить пакетную запись на диск по 1 МБ (`1 048 576` Б) в `src/lib/p2pEngine.ts` (`pendingChunks`, `pendingBytes`, `pendingStartOffset`, `flushIncomingBuffer`, `finalizeAbortedIncoming`) с гарантированным сбросом остатка при завершении, отмене и обрыве и сохранением `flushedBytes` в IndexedDB.
- [x] Добавить 15-секундный grace period при `connectionState === 'disconnected'` (`rtcStatus = 'reconnecting'`, предупреждение и отмена таймера при возврате в `'connected'`) в `src/lib/p2pEngine.ts` и `src/components/WorkspaceSidebar.tsx`.
- [x] Сохранить отображение прогресс-бара и объёма `bytesTransferred / fileSize` для статусов `error` и `cancelled` в `src/components/TransferQueue.tsx`.
- [x] Обновить `spec.md`, `plan.md`, `progress.md` и подтвердить прохождение `npm test`, `npm run lint`, `npm run build`.
- **Критерий готовности**: Запись крупных файлов ускорена за счёт 1 МБ батчей, кратковременный `disconnected` не сбрасывает активную передачу, тесты и сборка проходят без ошибок.
