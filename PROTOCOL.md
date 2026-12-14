# PROTOCOL.md — Единый контракт P2P-моста (Web/Render <-> Android)

## 1. Архитектура и транспорт
- Signaling & Auth: HTTPS + WebSocket (`wss://<HOST>/ws`) на Node.js (Render Free Tier). Через сервер файлы НЕ передаются.
- Data Transfer: WebRTC `RTCDataChannel` с именем `"file-transfer"`, `ordered: true`.
- ICE Servers: Конфигурация выдаётся сервером после авторизации (`iceServers`). По умолчанию используются бесплатные STUN (`stun:stun.cloudflare.com:3478`, `stun:stun.l.google.com:19302`) и опциональный TURN из ENV-переменных сервера.

## 2. Авторизация (HTTP)
### `POST /api/auth`
Request: `{ "password": "string" }`
Response `200 OK`:
```json
{
  "token": "hmac-or-jwt-session-token",
  "iceServers": [
    { "urls": "stun:stun.cloudflare.com:3478" },
    { "urls": "stun:stun.l.google.com:19302" }
  ]
}
```
Response `401 Unauthorized`: `{ "error": "Invalid password" }`.

## 3. WebSocket Signaling (`wss://<HOST>/ws`)
Сразу после открытия сокета клиент обязан отправить `auth` в течение 10 секунд.

### 3.1. Общие сообщения
- Auth:
  `{ "type": "auth", "token": "<token>", "role": "pc" | "phone", "peerId": "<uuid>" }`
  Ответ сервера: `{ "type": "auth:ok", "peerId": "<uuid>" }` или `{ "type": "auth:error", "message": "..." }`
- Heartbeat (каждые 25 сек, не даёт Render засыпать во время работы):
  Client -> Server: `{ "type": "ping", "ts": 1700000000 }`
  Server -> Client: `{ "type": "pong", "ts": 1700000000 }`

### 3.2. Регистрация ПК и список онлайн-ПК
- PC -> Server (после `auth:ok` и при переименовании):
  `{ "type": "pc:register", "pcId": "<uuid>", "name": "Office-PC-1" }`
- Server -> All Phones (при `auth:ok` телефона и при каждом входе/выходе/переименовании ПК):
  ```json
  {
    "type": "pc:list",
    "pcs": [
      { "pcId": "<uuid>", "name": "Office-PC-1", "connectedAt": 1700000000 }
    ]
  }
  ```

### 3.3. WebRTC Signaling (сервер маршрутизирует строго по `targetId`)
- `{ "type": "rtc:offer", "fromId": "<uuid>", "targetId": "<uuid>", "sessionId": "<uuid>", "sdp": "<sdp-string>" }`
- `{ "type": "rtc:answer", "fromId": "<uuid>", "targetId": "<uuid>", "sessionId": "<uuid>", "sdp": "<sdp-string>" }`
- `{ "type": "rtc:ice", "fromId": "<uuid>", "targetId": "<uuid>", "sessionId": "<uuid>", "candidate": { "candidate": "...", "sdpMid": "...", "sdpMLineIndex": 0 } }`
- `{ "type": "rtc:hangup", "fromId": "<uuid>", "targetId": "<uuid>", "sessionId": "<uuid>", "reason": "string" }`

## 4. Протокол передачи файлов поверх WebRTC DataChannel (`"file-transfer"`)
Двусторонний канал (инициатор Offer — обычно телефон, после открытия канала отправлять файлы может любая сторона).
Используются два типа фреймов: UTF-8 Text (JSON) для управления и Binary (`ArrayBuffer`/`ByteBuffer`) для чанков.

### 4.1. Жизненный цикл передачи одного файла
1. Отправитель -> Получатель (`file:offer`):
   ```json
   {
     "type": "file:offer",
     "transferId": "<uuid-v4>",
     "fileName": "archive.zip",
     "relativePath": "folder/archive.zip",
     "fileSize": 10737418240,
     "chunkSize": 32768
   }
   ```
   *(Рекомендуемый размер чанка по умолчанию — `32768` байт / 32 КБ; максимально допустимый — `65536` байт / 64 КБ, чтобы с учётом 24-байтного заголовка кадр гарантированно не превышал дефолтный SCTP `max-message-size = 65536` на различных WebRTC-стеках.)*
2. Получатель -> Отправитель (`file:accept` или `file:reject`):
   Получатель проверяет наличие незавершённой части файла с таким `fileName` и `fileSize` (или `transferId`).
   - Принять / докачать с `resumeOffset` байта (`0` если с нуля):
     `{ "type": "file:accept", "transferId": "<uuid-v4>", "resumeOffset": 0 }`
   - Отклонить:
     `{ "type": "file:reject", "transferId": "<uuid-v4>", "reason": "user_declined" }`
3. Потоковая отправка чанков (Binary frames):
   - Рекомендуемый размер полезной нагрузки чанка по умолчанию: `32 768` байт (32 КБ), максимум: до `65 536` байт (64 КБ).
   - Если `resumeOffset > 0`, отправитель прочитывает и хеширует префикс `0..resumeOffset` локально (для итогового SHA-256), а по сети шлёт чанки начиная с `resumeOffset`.
   - Backpressure: Отправитель обязан следить за `bufferedAmount` DataChannel. Порог паузы: 1 MB (`1048576`), возобновление при `bufferedAmountLowThreshold = 256 KB` (`262144`).
4. Формат бинарного пакета (ровно 24 байта заголовок + payload):
   - Байты `0..15` (16 байт): `transferId` в бинарном формате UUID (Big-Endian: MSB 8 байт, LSB 8 байт).
   - Байты `16..23` (8 байт): `byteOffset` (`uint64` Big-Endian) — смещение первого байта этого чанка в файле.
   - Байты `24..N`: сырые байты файла (по умолчанию до 32768 байт, максимум до 65536 байт).
5. Завершение и проверка целостности (Streaming SHA-256):
   - После отправки последнего байта Отправитель отправляет:
     `{ "type": "file:complete", "transferId": "<uuid-v4>", "totalBytes": 10737418240, "sha256": "<hex-64-chars>" }`
   - Получатель завершает потоковый расчёт SHA-256, сбрасывает файл на диск и отвечает:
     `{ "type": "file:verified", "transferId": "<uuid-v4>", "ok": true, "receivedSha256": "<hex-64-chars>" }`
6. Пауза / Отмена:
   `{ "type": "file:cancel", "transferId": "<uuid-v4>", "reason": "string" }`
