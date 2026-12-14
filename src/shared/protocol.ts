// Единый протокол P2P-моста (строго соответствует PROTOCOL.md)

export const DATA_CHANNEL_NAME = 'file-transfer';
export const DEFAULT_CHUNK_SIZE = 32768; // 32 КБ (с 24B заголовком = 32792 Б < SCTP 64 КиБ)
export const MAX_CHUNK_SIZE = 65536; // 64 КБ (обратная совместимость при приёме)
export const BINARY_HEADER_SIZE = 24; // 16 байт UUID + 8 байт uint64 byteOffset
export const BACKPRESSURE_HIGH_WATERMARK = 1048576; // 1 МБ
export const BACKPRESSURE_LOW_WATERMARK = 262144; // 256 КБ
export const WS_HEARTBEAT_INTERVAL_MS = 25000;
export const WS_AUTH_TIMEOUT_MS = 10000;
export const FALLBACK_BLOB_MAX_BYTES = 200 * 1024 * 1024; // 200 МБ

export type PeerRole = 'pc' | 'phone';

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface AuthResponse {
  token: string;
  iceServers: IceServerConfig[];
}

export interface PcInfo {
  pcId: string;
  name: string;
  connectedAt: number;
}

export interface RtcIceCandidatePayload {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
}

// --- WebSocket Signaling Messages ---

export interface WsAuthMessage {
  type: 'auth';
  token: string;
  role: PeerRole;
  peerId: string;
}

export interface WsAuthOkMessage {
  type: 'auth:ok';
  peerId: string;
}

export interface WsAuthErrorMessage {
  type: 'auth:error';
  message: string;
}

export interface WsPingMessage {
  type: 'ping';
  ts: number;
}

export interface WsPongMessage {
  type: 'pong';
  ts: number;
}

export interface WsPcRegisterMessage {
  type: 'pc:register';
  pcId: string;
  name: string;
}

export interface WsPcListMessage {
  type: 'pc:list';
  pcs: PcInfo[];
}

export interface WsRtcOfferMessage {
  type: 'rtc:offer';
  fromId: string;
  targetId: string;
  sessionId: string;
  sdp: string;
}

export interface WsRtcAnswerMessage {
  type: 'rtc:answer';
  fromId: string;
  targetId: string;
  sessionId: string;
  sdp: string;
}

export interface WsRtcIceMessage {
  type: 'rtc:ice';
  fromId: string;
  targetId: string;
  sessionId: string;
  candidate: RtcIceCandidatePayload;
}

export interface WsRtcHangupMessage {
  type: 'rtc:hangup';
  fromId: string;
  targetId: string;
  sessionId: string;
  reason: string;
}

export type WsClientMessage =
  | WsAuthMessage
  | WsPingMessage
  | WsPcRegisterMessage
  | WsRtcOfferMessage
  | WsRtcAnswerMessage
  | WsRtcIceMessage
  | WsRtcHangupMessage;

export type WsServerMessage =
  | WsAuthOkMessage
  | WsAuthErrorMessage
  | WsPongMessage
  | WsPcListMessage
  | WsRtcOfferMessage
  | WsRtcAnswerMessage
  | WsRtcIceMessage
  | WsRtcHangupMessage;

// --- WebRTC DataChannel JSON Control Frames ---

export interface FileOfferMessage {
  type: 'file:offer';
  transferId: string;
  fileName: string;
  relativePath: string;
  fileSize: number;
  chunkSize: number;
}

export interface FileAcceptMessage {
  type: 'file:accept';
  transferId: string;
  resumeOffset: number;
}

export interface FileRejectMessage {
  type: 'file:reject';
  transferId: string;
  reason: string;
}

export interface FileCompleteMessage {
  type: 'file:complete';
  transferId: string;
  totalBytes: number;
  sha256: string;
}

export interface FileVerifiedMessage {
  type: 'file:verified';
  transferId: string;
  ok: boolean;
  receivedSha256: string;
}

export interface FileCancelMessage {
  type: 'file:cancel';
  transferId: string;
  reason: string;
}

export type DataChannelControlMessage =
  | FileOfferMessage
  | FileAcceptMessage
  | FileRejectMessage
  | FileCompleteMessage
  | FileVerifiedMessage
  | FileCancelMessage;

// --- 24-Byte Binary Frame Codec (PROTOCOL.md §4.4) ---

const UUID_HEX_REGEX = /^[0-9a-f]{32}$/i;

export function uuidToBytes(uuid: string): Uint8Array {
  const hex = uuid.replace(/-/g, '');
  if (!UUID_HEX_REGEX.test(hex)) {
    throw new Error(`Invalid UUID format: "${uuid}"`);
  }
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function bytesToUuid(bytes: Uint8Array, offset = 0): string {
  if (offset < 0 || bytes.byteLength < offset + 16) {
    throw new Error('Insufficient bytes for UUID');
  }
  const hex: string[] = [];
  for (let i = 0; i < 16; i++) {
    hex.push(bytes[offset + i].toString(16).padStart(2, '0'));
  }
  const joined = hex.join('');
  return `${joined.slice(0, 8)}-${joined.slice(8, 12)}-${joined.slice(12, 16)}-${joined.slice(16, 20)}-${joined.slice(20, 32)}`;
}

export function encodeChunkPacket(
  transferId: string,
  byteOffset: number | bigint,
  payload: Uint8Array
): Uint8Array {
  const bigOffset = typeof byteOffset === 'bigint' ? byteOffset : BigInt(byteOffset);
  if (bigOffset < 0n) {
    throw new Error(`byteOffset must be non-negative, got ${bigOffset}`);
  }
  if (payload.byteLength > MAX_CHUNK_SIZE) {
    throw new Error(
      `Payload exceeds max chunk size (${MAX_CHUNK_SIZE}): ${payload.byteLength}`
    );
  }

  const uuidBytes = uuidToBytes(transferId);
  const packet = new Uint8Array(BINARY_HEADER_SIZE + payload.byteLength);
  packet.set(uuidBytes, 0);

  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  view.setBigUint64(16, bigOffset, false); // Big-Endian uint64

  packet.set(payload, BINARY_HEADER_SIZE);
  return packet;
}

export interface DecodedChunkPacket {
  transferId: string;
  byteOffset: number;
  payload: Uint8Array;
}

export function decodeChunkPacket(frame: ArrayBuffer | Uint8Array): DecodedChunkPacket {
  const bytes = frame instanceof Uint8Array ? frame : new Uint8Array(frame);
  if (bytes.byteLength < BINARY_HEADER_SIZE) {
    throw new Error(
      `Binary chunk frame too short: expected >= ${BINARY_HEADER_SIZE} bytes, got ${bytes.byteLength}`
    );
  }

  const transferId = bytesToUuid(bytes, 0);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const bigOffset = view.getBigUint64(16, false); // Big-Endian uint64

  if (bigOffset > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`byteOffset exceeds MAX_SAFE_INTEGER: ${bigOffset}`);
  }

  const payload = bytes.subarray(BINARY_HEADER_SIZE);
  if (payload.byteLength > MAX_CHUNK_SIZE) {
    throw new Error(
      `Decoded payload exceeds max chunk size (${MAX_CHUNK_SIZE}): ${payload.byteLength}`
    );
  }

  return {
    transferId,
    byteOffset: Number(bigOffset),
    payload,
  };
}

// --- Resume & Chunking Helpers ---

export interface ResumePlan {
  resumeOffset: number;
  remainingBytes: number;
  totalChunks: number;
  remainingChunks: number;
  alreadyComplete: boolean;
}

export function computeResumePlan(
  fileSize: number,
  existingBytes: number,
  chunkSize = DEFAULT_CHUNK_SIZE
): ResumePlan {
  const safeSize = Math.max(0, Math.floor(fileSize));
  const safeChunk = Math.max(1, Math.floor(chunkSize));
  const clampedExisting = Math.min(Math.max(0, Math.floor(existingBytes)), safeSize);
  const remainingBytes = safeSize - clampedExisting;
  const totalChunks = safeSize === 0 ? 0 : Math.ceil(safeSize / safeChunk);
  const remainingChunks = remainingBytes === 0 ? 0 : Math.ceil(remainingBytes / safeChunk);

  return {
    resumeOffset: clampedExisting,
    remainingBytes,
    totalChunks,
    remainingChunks,
    alreadyComplete: remainingBytes === 0,
  };
}

export function computeChunkRange(
  offset: number,
  fileSize: number,
  chunkSize = DEFAULT_CHUNK_SIZE
): { start: number; end: number; length: number } {
  const start = Math.min(Math.max(0, Math.floor(offset)), Math.max(0, Math.floor(fileSize)));
  const end = Math.min(start + Math.max(1, Math.floor(chunkSize)), Math.max(0, Math.floor(fileSize)));
  return {
    start,
    end,
    length: Math.max(0, end - start),
  };
}
