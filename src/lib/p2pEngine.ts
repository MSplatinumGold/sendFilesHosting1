import { createSHA256, type IHasher } from 'hash-wasm';
import {
  BACKPRESSURE_HIGH_WATERMARK,
  BACKPRESSURE_LOW_WATERMARK,
  DATA_CHANNEL_NAME,
  DEFAULT_CHUNK_SIZE,
  FALLBACK_BLOB_MAX_BYTES,
  WS_HEARTBEAT_INTERVAL_MS,
  computeChunkRange,
  computeResumePlan,
  decodeChunkPacket,
  encodeChunkPacket,
  type DataChannelControlMessage,
  type FileOfferMessage,
  type IceServerConfig,
  type WsServerMessage,
} from '../shared/protocol';
import {
  resolveFileHandleInDirectory,
  sanitizeFileName,
  supportsSaveFilePicker,
  verifyHandlePermission,
} from './fsAccess';
import {
  createHasherFromPrefix,
  deleteIncompleteTransfer,
  getIncompleteTransfer,
  listIncompleteTransfers,
  makeTransferKey,
  saveIncompleteTransfer,
  type IncompleteTransferRecord,
} from './resumeStore';
import type {
  RtcStatus,
  TransferItem,
  TransportRoute,
  WsStatus,
} from './types';

const TOKEN_STORAGE_KEY = 'p2p_bridge_token';
const ICE_STORAGE_KEY = 'p2p_bridge_ice_servers';
const PC_ID_STORAGE_KEY = 'p2p_bridge_pc_id';
const PC_NAME_STORAGE_KEY = 'p2p_bridge_pc_name';
const STALL_TIMEOUT_MS = 10_000;
const DISCONNECT_GRACE_MS = 15_000;
const WRITE_BATCH_BYTES = 1048576; // 1 МБ пакетная запись на диск
const STALL_DIAGNOSTIC_MESSAGE =
  'Данные не поступают уже >10 сек. Проверьте ошибку во вкладке "Передачи" на телефоне; если там тоже 0%, отключите UDP-фильтр в zapret на ПК или добавьте TURN-сервер в переменные Render';
const RECONNECTING_NOTICE = 'Временный обрыв связи, ожидание восстановления...';

export interface EngineSnapshot {
  wsStatus: WsStatus;
  rtcStatus: RtcStatus;
  transportRoute: TransportRoute;
  connectedPhoneId: string | null;
  pcId: string;
  pcName: string;
  autoSaveDirName: string | null;
  transfers: TransferItem[];
  incompleteRecords: IncompleteTransferRecord[];
  lastError: string | null;
}

interface OutgoingContext {
  transferId: string;
  file: File;
  cancelled: boolean;
  sending: boolean;
  lastByteActivityAt?: number;
  resolveAccept?: (resumeOffset: number) => void;
  rejectAccept?: (err: Error) => void;
  resolveVerified?: (ok: boolean, receivedSha256: string) => void;
  rejectVerified?: (err: Error) => void;
}

interface IncomingContext {
  offer: FileOfferMessage;
  storageMode: 'fs_disk' | 'blob_memory';
  handle?: FileSystemFileHandle;
  writable?: FileSystemWritableFileStream;
  blobChunks?: Uint8Array[];
  hasher?: IHasher;
  expectedWriteOffset: number;
  bytesReceived: number;
  flushedBytes: number;
  resumeOffset: number;
  lastDbPersistBytes: number;
  pendingChunks: Uint8Array[];
  pendingBytes: number;
  pendingStartOffset: number;
  writeChain: Promise<void>;
  cancelled: boolean;
  startedAt: number;
  lastByteActivityAt?: number;
}

function getOrCreatePcId(): string {
  const existing = localStorage.getItem(PC_ID_STORAGE_KEY);
  if (existing && existing.length > 0) {
    return existing;
  }
  const generated = crypto.randomUUID();
  localStorage.setItem(PC_ID_STORAGE_KEY, generated);
  return generated;
}

function getSavedPcName(): string {
  return localStorage.getItem(PC_NAME_STORAGE_KEY)?.trim() || 'Рабочий-ПК';
}

export function getStoredToken(): string | null {
  return sessionStorage.getItem(TOKEN_STORAGE_KEY);
}

export function getStoredIceServers(): IceServerConfig[] {
  try {
    const raw = sessionStorage.getItem(ICE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as IceServerConfig[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    }
  } catch {
    // ignore
  }
  return [
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'stun:stun.l.google.com:19302' },
  ];
}

export function saveAuthSession(token: string, iceServers: IceServerConfig[]): void {
  sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
  sessionStorage.setItem(ICE_STORAGE_KEY, JSON.stringify(iceServers));
}

export function clearAuthSession(): void {
  sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  sessionStorage.removeItem(ICE_STORAGE_KEY);
}

function waitForBufferedAmountLow(
  dc: RTCDataChannel,
  isCancelled: () => boolean
): Promise<void> {
  if (dc.bufferedAmount < BACKPRESSURE_HIGH_WATERMARK) {
    return Promise.resolve();
  }
  dc.bufferedAmountLowThreshold = BACKPRESSURE_LOW_WATERMARK;

  return new Promise((resolve, reject) => {
    let settled = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    const cleanup = () => {
      dc.removeEventListener('bufferedamountlow', onLow);
      dc.removeEventListener('close', onClose);
      dc.removeEventListener('error', onClose);
      if (pollTimer) {
        clearInterval(pollTimer);
      }
    };

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) reject(err);
      else resolve();
    };

    const onLow = () => finish();
    const onClose = () => finish(new Error('Канал передачи данных закрыт'));

    dc.addEventListener('bufferedamountlow', onLow);
    dc.addEventListener('close', onClose);
    dc.addEventListener('error', onClose);

    // Страховочный поллинг на случай пропущенного события в браузере или отмены
    pollTimer = setInterval(() => {
      if (isCancelled()) {
        finish(new Error('Передача отменена'));
        return;
      }
      if (dc.readyState !== 'open') {
        finish(new Error('Канал передачи закрыт'));
        return;
      }
      if (dc.bufferedAmount <= BACKPRESSURE_LOW_WATERMARK) {
        finish();
      }
    }, 50);
  });
}

export class P2PBridgeEngine {
  private ws: WebSocket | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private intentionalDisconnect = false;

  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private remotePeerId: string | null = null;
  private currentSessionId: string | null = null;
  private pendingIceCandidates: RTCIceCandidateInit[] = [];

  private token: string | null = null;
  private iceServers: IceServerConfig[] = getStoredIceServers();
  private pcId: string = getOrCreatePcId();
  private pcName: string = getSavedPcName();

  private autoSaveDir: FileSystemDirectoryHandle | null = null;
  private wsStatus: WsStatus = 'disconnected';
  private rtcStatus: RtcStatus = 'idle';
  private transportRoute: TransportRoute = 'unknown';
  private lastError: string | null = null;

  private transfers = new Map<string, TransferItem>();
  private outgoingContexts = new Map<string, OutgoingContext>();
  private incomingContexts = new Map<string, IncomingContext>();
  private incompleteRecords: IncompleteTransferRecord[] = [];
  private outgoingPumpActive = false;

  private speedTrackers = new Map<string, { lastTime: number; lastBytes: number }>();
  private uiNotifyTimer: ReturnType<typeof setTimeout> | null = null;
  private stallTimer: ReturnType<typeof setInterval> | null = null;
  private disconnectGraceTimer: ReturnType<typeof setTimeout> | null = null;

  private onSnapshot: (snapshot: EngineSnapshot) => void;
  private onAuthExpired: (reason: string) => void;

  constructor(
    onSnapshot: (snapshot: EngineSnapshot) => void,
    onAuthExpired: (reason: string) => void
  ) {
    this.onSnapshot = onSnapshot;
    this.onAuthExpired = onAuthExpired;
    void this.refreshIncompleteRecords();
  }

  public getSnapshot(): EngineSnapshot {
    return {
      wsStatus: this.wsStatus,
      rtcStatus: this.rtcStatus,
      transportRoute: this.transportRoute,
      connectedPhoneId: this.remotePeerId,
      pcId: this.pcId,
      pcName: this.pcName,
      autoSaveDirName: this.autoSaveDir?.name ?? null,
      transfers: Array.from(this.transfers.values()).sort((a, b) => b.createdAt - a.createdAt),
      incompleteRecords: this.incompleteRecords,
      lastError: this.lastError,
    };
  }

  private emitNow(): void {
    if (this.uiNotifyTimer) {
      clearTimeout(this.uiNotifyTimer);
      this.uiNotifyTimer = null;
    }
    this.onSnapshot(this.getSnapshot());
  }

  private emitThrottled(): void {
    if (this.uiNotifyTimer) {
      return;
    }
    this.uiNotifyTimer = setTimeout(() => {
      this.uiNotifyTimer = null;
      this.onSnapshot(this.getSnapshot());
    }, 150);
  }

  public async refreshIncompleteRecords(): Promise<void> {
    this.incompleteRecords = await listIncompleteTransfers();
    this.emitNow();
  }

  public async removeIncompleteRecord(fileName: string, fileSize: number): Promise<void> {
    await deleteIncompleteTransfer(fileName, fileSize);
    await this.refreshIncompleteRecords();
  }

  public start(token: string, iceServers: IceServerConfig[]): void {
    this.token = token;
    this.iceServers = iceServers;
    this.intentionalDisconnect = false;
    this.lastError = null;
    this.connectWebSocket();
  }

  public stop(): void {
    this.intentionalDisconnect = true;
    this.clearTimers();
    this.cleanupPeerConnection();
    if (this.ws) {
      this.ws.close(1000, 'User logout');
      this.ws = null;
    }
    this.wsStatus = 'disconnected';
    this.emitNow();
  }

  public setPcName(nextName: string): void {
    const trimmed = nextName.trim().slice(0, 64) || 'Рабочий-ПК';
    this.pcName = trimmed;
    localStorage.setItem(PC_NAME_STORAGE_KEY, trimmed);
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.wsStatus === 'online') {
      this.sendWs({
        type: 'pc:register',
        pcId: this.pcId,
        name: this.pcName,
      });
    }
    this.emitNow();
  }

  public setAutoSaveDirectory(dir: FileSystemDirectoryHandle | null): void {
    this.autoSaveDir = dir;
    this.emitNow();
  }

  public clearFinishedTransfers(): void {
    for (const [id, item] of this.transfers.entries()) {
      if (
        item.status === 'completed' ||
        item.status === 'rejected' ||
        item.status === 'cancelled' ||
        item.status === 'error'
      ) {
        this.transfers.delete(id);
        this.speedTrackers.delete(id);
      }
    }
    this.emitNow();
  }

  public removeTransferItem(transferId: string): void {
    this.transfers.delete(transferId);
    this.speedTrackers.delete(transferId);
    this.emitNow();
  }

  private clearTimers(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    if (this.stallTimer) {
      clearInterval(this.stallTimer);
      this.stallTimer = null;
    }
    if (this.disconnectGraceTimer) {
      clearTimeout(this.disconnectGraceTimer);
      this.disconnectGraceTimer = null;
    }
  }

  private ensureStallMonitor(): void {
    if (this.stallTimer) return;
    this.stallTimer = setInterval(() => {
      const now = Date.now();
      let hasTransferring = false;
      let changed = false;

      for (const [id, item] of this.transfers.entries()) {
        if (item.status !== 'transferring') {
          if (item.stallWarning) {
            item.stallWarning = undefined;
            changed = true;
          }
          continue;
        }

        hasTransferring = true;
        const inCtx = this.incomingContexts.get(id);
        const outCtx = this.outgoingContexts.get(id);
        const lastActivity =
          inCtx?.lastByteActivityAt ??
          outCtx?.lastByteActivityAt ??
          inCtx?.startedAt;

        if (item.bytesTransferred > item.resumeOffset) {
          if (item.stallWarning) {
            item.stallWarning = undefined;
            changed = true;
          }
        } else if (
          lastActivity !== undefined &&
          now - lastActivity >= STALL_TIMEOUT_MS &&
          !item.stallWarning
        ) {
          item.stallWarning = STALL_DIAGNOSTIC_MESSAGE;
          changed = true;
        }
      }

      if (!hasTransferring && this.stallTimer) {
        clearInterval(this.stallTimer);
        this.stallTimer = null;
      }
      if (changed) {
        this.emitNow();
      }
    }, 2000);
  }

  private sendWs(payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  private connectWebSocket(): void {
    if (!this.token || this.intentionalDisconnect) {
      return;
    }

    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }

    this.wsStatus = 'connecting';
    this.emitNow();

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;
    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws || !this.token) return;
      this.sendWs({
        type: 'auth',
        token: this.token,
        role: 'pc',
        peerId: this.pcId,
      });
    };

    ws.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      let msg: WsServerMessage;
      try {
        msg = JSON.parse(event.data) as WsServerMessage;
      } catch {
        return;
      }
      this.handleWsMessage(msg);
    };

    ws.onerror = () => {
      this.lastError = 'Ошибка WebSocket-соединения с сервером сигналинга';
      this.emitThrottled();
    };

    ws.onclose = (event) => {
      if (this.heartbeatTimer) {
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
      if (this.ws === ws) {
        this.ws = null;
      }
      this.wsStatus = 'disconnected';
      this.emitNow();

      if (!this.intentionalDisconnect && event.code !== 1008) {
        const delay = Math.min(5000, 1500 * Math.pow(1.5, this.reconnectAttempt));
        this.reconnectAttempt++;
        this.reconnectTimer = setTimeout(() => this.connectWebSocket(), delay);
      }
    };
  }

  private handleWsMessage(msg: WsServerMessage): void {
    switch (msg.type) {
      case 'auth:ok': {
        this.wsStatus = 'online';
        this.reconnectAttempt = 0;
        this.lastError = null;
        this.sendWs({
          type: 'pc:register',
          pcId: this.pcId,
          name: this.pcName,
        });
        if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = setInterval(() => {
          this.sendWs({ type: 'ping', ts: Date.now() });
        }, WS_HEARTBEAT_INTERVAL_MS);
        this.emitNow();
        break;
      }

      case 'auth:error': {
        this.intentionalDisconnect = true;
        this.wsStatus = 'disconnected';
        this.clearTimers();
        this.onAuthExpired(msg.message || 'Сессия истекла, войдите заново');
        break;
      }

      case 'pong':
        break;

      case 'rtc:offer': {
        void this.handleIncomingRtcOffer(msg.fromId, msg.sessionId, msg.sdp);
        break;
      }

      case 'rtc:answer': {
        if (this.pc && msg.sessionId === this.currentSessionId) {
          void this.pc.setRemoteDescription({ type: 'answer', sdp: msg.sdp }).then(() => {
            void this.flushPendingIce();
          });
        }
        break;
      }

      case 'rtc:ice': {
        if (msg.sessionId !== this.currentSessionId || !this.pc) {
          return;
        }
        const candidate: RTCIceCandidateInit = {
          candidate: msg.candidate.candidate,
          sdpMid: msg.candidate.sdpMid ?? undefined,
          sdpMLineIndex: msg.candidate.sdpMLineIndex ?? undefined,
        };
        if (this.pc.remoteDescription) {
          void this.pc.addIceCandidate(candidate).catch(() => {});
        } else {
          this.pendingIceCandidates.push(candidate);
        }
        break;
      }

      case 'rtc:hangup': {
        if (!this.currentSessionId || msg.sessionId === this.currentSessionId) {
          this.cleanupPeerConnection();
          this.emitNow();
        }
        break;
      }

      default:
        break;
    }
  }

  private async flushPendingIce(): Promise<void> {
    if (!this.pc || !this.pc.remoteDescription) return;
    const queued = this.pendingIceCandidates.splice(0);
    for (const c of queued) {
      try {
        await this.pc.addIceCandidate(c);
      } catch {
        // ignore stale ICE candidate
      }
    }
  }

  private async handleIncomingRtcOffer(
    fromId: string,
    sessionId: string,
    sdp: string
  ): Promise<void> {
    this.cleanupPeerConnection();

    this.remotePeerId = fromId;
    this.currentSessionId = sessionId;
    this.rtcStatus = 'negotiating';
    this.transportRoute = 'unknown';
    this.lastError = null;
    this.pendingIceCandidates = [];
    this.emitNow();

    const pc = new RTCPeerConnection({
      iceServers: this.iceServers,
    });
    this.pc = pc;

    pc.onicecandidate = (event) => {
      if (event.candidate && this.remotePeerId && this.currentSessionId) {
        this.sendWs({
          type: 'rtc:ice',
          fromId: this.pcId,
          targetId: this.remotePeerId,
          sessionId: this.currentSessionId,
          candidate: {
            candidate: event.candidate.candidate,
            sdpMid: event.candidate.sdpMid,
            sdpMLineIndex: event.candidate.sdpMLineIndex,
          },
        });
      }
    };

    pc.ondatachannel = (event) => {
      if (event.channel.label === DATA_CHANNEL_NAME || !this.dc) {
        this.attachDataChannel(event.channel);
      }
    };

    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      switch (pc.connectionState) {
        case 'connected':
          if (this.disconnectGraceTimer) {
            clearTimeout(this.disconnectGraceTimer);
            this.disconnectGraceTimer = null;
          }
          if (this.lastError === RECONNECTING_NOTICE) {
            this.lastError = null;
          }
          this.rtcStatus = 'connected';
          this.startStatsMonitor(pc);
          break;
        case 'failed':
          if (this.disconnectGraceTimer) {
            clearTimeout(this.disconnectGraceTimer);
            this.disconnectGraceTimer = null;
          }
          this.rtcStatus = 'failed';
          this.transportRoute = 'unknown';
          this.lastError = 'Не удалось установить WebRTC-соединение (проверьте NAT/TURN)';
          this.abortActiveTransfers('Разрыв WebRTC-соединения');
          break;
        case 'disconnected':
          this.rtcStatus = 'reconnecting';
          this.lastError = RECONNECTING_NOTICE;
          if (!this.disconnectGraceTimer) {
            this.disconnectGraceTimer = setTimeout(() => {
              this.disconnectGraceTimer = null;
              if (this.pc === pc && pc.connectionState !== 'connected') {
                this.rtcStatus = 'failed';
                this.transportRoute = 'unknown';
                this.lastError = 'Соединение со смартфоном не восстановилось за 15 сек';
                this.abortActiveTransfers('Соединение со смартфоном закрыто');
                this.emitNow();
              }
            }, DISCONNECT_GRACE_MS);
          }
          break;
        case 'closed':
          if (this.disconnectGraceTimer) {
            clearTimeout(this.disconnectGraceTimer);
            this.disconnectGraceTimer = null;
          }
          this.rtcStatus = 'idle';
          this.transportRoute = 'unknown';
          if (this.lastError === RECONNECTING_NOTICE) {
            this.lastError = null;
          }
          this.abortActiveTransfers('Соединение со смартфоном закрыто');
          break;
        default:
          break;
      }
      this.emitNow();
    };

    try {
      await pc.setRemoteDescription({ type: 'offer', sdp });
      await this.flushPendingIce();
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);

      this.sendWs({
        type: 'rtc:answer',
        fromId: this.pcId,
        targetId: fromId,
        sessionId,
        sdp: answer.sdp ?? '',
      });
    } catch (err) {
      this.lastError =
        err instanceof Error ? err.message : 'Ошибка согласования WebRTC Offer/Answer';
      this.rtcStatus = 'failed';
      this.emitNow();
    }
  }

  private attachDataChannel(channel: RTCDataChannel): void {
    channel.binaryType = 'arraybuffer';
    this.dc = channel;

    channel.onopen = () => {
      this.rtcStatus = 'connected';
      if (this.pc) {
        this.startStatsMonitor(this.pc);
      }
      this.emitNow();
      void this.pumpOutgoingQueue();
    };

    channel.onclose = () => {
      if (this.dc === channel) {
        this.dc = null;
      }
      this.abortActiveTransfers('Канал передачи данных закрыт');
      this.emitNow();
    };

    channel.onerror = (event) => {
      console.error('[P2P] DataChannel error:', event);
      this.lastError = 'Ошибка WebRTC DataChannel при передаче данных';
      this.emitThrottled();
    };

    channel.onmessage = (event) => {
      if (typeof event.data === 'string') {
        try {
          const msg = JSON.parse(event.data) as DataChannelControlMessage;
          void this.handleDataChannelControl(msg);
        } catch (err) {
          console.warn('[P2P] Failed to parse DataChannel JSON frame:', err);
        }
      } else if (event.data instanceof ArrayBuffer) {
        this.handleBinaryChunk(event.data);
      } else if (event.data instanceof Blob) {
        void event.data.arrayBuffer().then((buf) => this.handleBinaryChunk(buf));
      }
    };
  }

  private startStatsMonitor(pc: RTCPeerConnection): void {
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
    }
    const inspect = async () => {
      if (this.pc !== pc) return;
      try {
        const stats = await pc.getStats();
        let selectedPair = null as Record<string, unknown> | null;
        const candidates = new Map<string, Record<string, unknown>>();

        for (const report of stats.values()) {
          const r = report as unknown as Record<string, unknown>;
          if (r.type === 'local-candidate' || r.type === 'remote-candidate') {
            candidates.set(String(r.id), r);
          } else if (r.type === 'transport' && r.selectedCandidatePairId) {
            const pair = stats.get(String(r.selectedCandidatePairId));
            if (pair) {
              selectedPair = pair as unknown as Record<string, unknown>;
            }
          }
        }

        if (!selectedPair) {
          for (const report of stats.values()) {
            const r = report as unknown as Record<string, unknown>;
            if (
              r.type === 'candidate-pair' &&
              r.state === 'succeeded' &&
              (r.nominated === true || !selectedPair)
            ) {
              selectedPair = r;
            }
          }
        }

        if (selectedPair) {
          const local = candidates.get(String(selectedPair.localCandidateId));
          const remote = candidates.get(String(selectedPair.remoteCandidateId));
          const isRelay =
            local?.candidateType === 'relay' || remote?.candidateType === 'relay';
          const nextRoute: TransportRoute = isRelay ? 'relay' : 'p2p';
          if (this.transportRoute !== nextRoute) {
            this.transportRoute = nextRoute;
            this.emitNow();
          }
        }
      } catch {
        // ignore getStats failure
      }
    };

    void inspect();
    this.statsTimer = setInterval(() => {
      void inspect();
    }, 2500);
  }

  private cleanupPeerConnection(): void {
    if (this.disconnectGraceTimer) {
      clearTimeout(this.disconnectGraceTimer);
      this.disconnectGraceTimer = null;
    }
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    if (this.dc) {
      this.dc.onclose = null;
      this.dc.onmessage = null;
      try {
        this.dc.close();
      } catch {
        // ignore
      }
      this.dc = null;
    }
    if (this.pc) {
      this.pc.onconnectionstatechange = null;
      this.pc.ondatachannel = null;
      this.pc.onicecandidate = null;
      try {
        this.pc.close();
      } catch {
        // ignore
      }
      this.pc = null;
    }
    this.abortActiveTransfers('Сеанс WebRTC завершён');
    this.remotePeerId = null;
    this.currentSessionId = null;
    this.rtcStatus = 'idle';
    this.transportRoute = 'unknown';
    this.pendingIceCandidates = [];
  }

  private async flushIncomingBuffer(ctx: IncomingContext): Promise<void> {
    if (ctx.pendingBytes === 0 || ctx.pendingChunks.length === 0) {
      return;
    }
    const merged = new Uint8Array(ctx.pendingBytes);
    let pos = 0;
    for (const chunk of ctx.pendingChunks) {
      merged.set(chunk, pos);
      pos += chunk.byteLength;
    }
    const writeOffset = ctx.pendingStartOffset;
    const writeLen = ctx.pendingBytes;
    ctx.pendingChunks = [];
    ctx.pendingBytes = 0;

    if (ctx.storageMode === 'fs_disk' && ctx.writable) {
      if (writeOffset !== ctx.expectedWriteOffset) {
        await ctx.writable.seek(writeOffset);
      }
      await ctx.writable.write(merged);
      ctx.expectedWriteOffset = writeOffset + writeLen;
      ctx.flushedBytes = Math.max(ctx.flushedBytes, writeOffset + writeLen);
    } else if (ctx.storageMode === 'blob_memory' && ctx.blobChunks) {
      ctx.blobChunks.push(merged);
      ctx.flushedBytes = Math.max(ctx.flushedBytes, writeOffset + writeLen);
    }
  }

  private finalizeAbortedIncoming(transferId: string, ctx: IncomingContext): void {
    ctx.cancelled = true;
    void ctx.writeChain
      .catch(() => {})
      .then(async () => {
        try {
          if (ctx.storageMode === 'fs_disk' && ctx.writable) {
            await this.flushIncomingBuffer(ctx);
            await ctx.writable.close().catch(() => {});
            ctx.writable = undefined;
          }
        } catch {
          // ignore flush errors on abort
        }
        if (ctx.handle && ctx.flushedBytes > 0) {
          await saveIncompleteTransfer({
            key: makeTransferKey(ctx.offer.fileName, ctx.offer.fileSize),
            transferId,
            fileName: ctx.offer.fileName,
            relativePath: ctx.offer.relativePath,
            fileSize: ctx.offer.fileSize,
            bytesReceived: ctx.flushedBytes,
            updatedAt: Date.now(),
            handle: ctx.handle,
          });
          await this.refreshIncompleteRecords();
        }
      });
  }

  private abortActiveTransfers(reason: string): void {
    for (const [id, ctx] of this.outgoingContexts.entries()) {
      const item = this.transfers.get(id);
      if (item && (item.status === 'transferring' || item.status === 'hashing_prefix' || item.status === 'verifying')) {
        ctx.cancelled = true;
        ctx.rejectAccept?.(new Error(reason));
        ctx.rejectVerified?.(new Error(reason));
        item.status = 'error';
        item.errorMessage = reason;
        item.stallWarning = undefined;
        item.speedBps = 0;
        item.etaSeconds = null;
      }
    }

    for (const [id, ctx] of this.incomingContexts.entries()) {
      const item = this.transfers.get(id);
      if (
        item &&
        (item.status === 'transferring' ||
          item.status === 'hashing_prefix' ||
          item.status === 'verifying' ||
          item.status === 'awaiting_accept')
      ) {
        this.finalizeAbortedIncoming(id, ctx);
        item.status = 'error';
        item.errorMessage = reason;
        item.stallWarning = undefined;
        item.speedBps = 0;
        item.etaSeconds = null;
        this.incomingContexts.delete(id);
      }
    }
    this.outgoingPumpActive = false;
  }

  private sendControl(msg: DataChannelControlMessage): boolean {
    if (!this.dc || this.dc.readyState !== 'open') {
      console.warn('[P2P] sendControl skipped: DataChannel is not open', msg.type, msg);
      return false;
    }
    try {
      this.dc.send(JSON.stringify(msg));
      return true;
    } catch (err) {
      console.error('[P2P] sendControl failed:', msg.type, err);
      return false;
    }
  }

  // --- Speed & ETA calculator ---

  private updateTransferMetrics(transferId: string, newBytes: number, totalBytes: number): void {
    const item = this.transfers.get(transferId);
    if (!item) return;

    const now = performance.now();
    const tracker = this.speedTrackers.get(transferId);
    if (!tracker) {
      this.speedTrackers.set(transferId, { lastTime: now, lastBytes: newBytes });
      item.bytesTransferred = newBytes;
      return;
    }

    const dtSec = (now - tracker.lastTime) / 1000;
    if (dtSec >= 0.25) {
      const deltaBytes = Math.max(0, newBytes - tracker.lastBytes);
      const instantSpeed = deltaBytes / dtSec;
      const smoothed = item.speedBps > 0 ? item.speedBps * 0.65 + instantSpeed * 0.35 : instantSpeed;
      item.speedBps = smoothed;
      const remaining = Math.max(0, totalBytes - newBytes);
      item.etaSeconds = smoothed > 1024 ? remaining / smoothed : null;
      tracker.lastTime = now;
      tracker.lastBytes = newBytes;
    }

    item.bytesTransferred = newBytes;
  }

  // --- Outgoing Transfers (PC -> Phone) ---

  public enqueueFiles(files: FileList | File[]): void {
    const list = Array.from(files);
    for (const file of list) {
      const transferId = crypto.randomUUID();
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
      const item: TransferItem = {
        transferId,
        direction: 'outgoing',
        fileName: file.name,
        relativePath: rel,
        fileSize: file.size,
        bytesTransferred: 0,
        resumeOffset: 0,
        speedBps: 0,
        etaSeconds: null,
        status: 'waiting_peer',
        storageMode: 'fs_disk',
        createdAt: Date.now(),
      };
      this.transfers.set(transferId, item);
      this.outgoingContexts.set(transferId, {
        transferId,
        file,
        cancelled: false,
        sending: false,
      });
    }
    this.emitNow();
    void this.pumpOutgoingQueue();
  }

  private async pumpOutgoingQueue(): Promise<void> {
    if (this.outgoingPumpActive) return;
    if (!this.dc || this.dc.readyState !== 'open') return;

    this.outgoingPumpActive = true;
    try {
      while (this.dc && this.dc.readyState === 'open') {
        const nextCtx = Array.from(this.outgoingContexts.values()).find((c) => {
          const item = this.transfers.get(c.transferId);
          return !c.cancelled && !c.sending && item?.status === 'waiting_peer';
        });

        if (!nextCtx) break;
        nextCtx.sending = true;
        await this.executeOutgoingTransfer(nextCtx);
      }
    } finally {
      this.outgoingPumpActive = false;
    }
  }

  private async executeOutgoingTransfer(ctx: OutgoingContext): Promise<void> {
    const item = this.transfers.get(ctx.transferId);
    if (!item || !this.dc || this.dc.readyState !== 'open') return;

    try {
      const sendChunkSize = Math.min(DEFAULT_CHUNK_SIZE, 32768);
      const acceptPromise = new Promise<number>((resolve, reject) => {
        ctx.resolveAccept = resolve;
        ctx.rejectAccept = reject;
      });

      const offerSent = this.sendControl({
        type: 'file:offer',
        transferId: ctx.transferId,
        fileName: item.fileName,
        relativePath: item.relativePath,
        fileSize: item.fileSize,
        chunkSize: sendChunkSize,
      });
      if (!offerSent) {
        throw new Error('Не удалось отправить предложение файла (DataChannel не открыт)');
      }

      const rawResumeOffset = await acceptPromise;
      if (ctx.cancelled) return;

      const plan = computeResumePlan(item.fileSize, rawResumeOffset, sendChunkSize);
      const resumeOffset = plan.resumeOffset;
      item.resumeOffset = resumeOffset;
      item.bytesTransferred = resumeOffset;

      let hasher: IHasher;
      if (resumeOffset > 0) {
        item.status = 'hashing_prefix';
        this.emitNow();
        hasher = await createHasherFromPrefix(
          ctx.file,
          resumeOffset,
          (hashed) => {
            item.bytesTransferred = hashed;
            this.emitThrottled();
          },
          () => ctx.cancelled
        );
      } else {
        hasher = await createSHA256();
        hasher.init();
      }

      if (ctx.cancelled) return;

      item.status = 'transferring';
      item.stallWarning = undefined;
      ctx.lastByteActivityAt = Date.now();
      this.speedTrackers.set(ctx.transferId, {
        lastTime: performance.now(),
        lastBytes: resumeOffset,
      });
      this.ensureStallMonitor();
      this.emitNow();

      let offset = resumeOffset;
      while (offset < item.fileSize) {
        if (ctx.cancelled) return;
        const dc = this.dc;
        if (!dc || dc.readyState !== 'open') {
          throw new Error('Канал передачи данных закрыт');
        }

        if (dc.bufferedAmount >= BACKPRESSURE_HIGH_WATERMARK) {
          await waitForBufferedAmountLow(dc, () => ctx.cancelled);
        }
        if (ctx.cancelled) return;

        const range = computeChunkRange(offset, item.fileSize, sendChunkSize);
        const sliceBuffer = await ctx.file.slice(range.start, range.end).arrayBuffer();
        const chunkBytes = new Uint8Array(sliceBuffer);
        hasher.update(chunkBytes);

        const packet = encodeChunkPacket(ctx.transferId, offset, chunkBytes);
        dc.send(packet as Uint8Array<ArrayBuffer>);

        offset = range.end;
        ctx.lastByteActivityAt = Date.now();
        item.stallWarning = undefined;
        this.updateTransferMetrics(ctx.transferId, offset, item.fileSize);
        this.emitThrottled();
      }

      if (ctx.cancelled) return;

      const sha256 = hasher.digest('hex');
      item.sha256Expected = sha256;
      item.status = 'verifying';
      item.stallWarning = undefined;
      item.speedBps = 0;
      item.etaSeconds = null;
      this.emitNow();

      const verifiedPromise = new Promise<{ ok: boolean; receivedSha256: string }>(
        (resolve, reject) => {
          ctx.resolveVerified = (ok, receivedSha256) => resolve({ ok, receivedSha256 });
          ctx.rejectVerified = reject;
        }
      );

      const completeSent = this.sendControl({
        type: 'file:complete',
        transferId: ctx.transferId,
        totalBytes: item.fileSize,
        sha256,
      });
      if (!completeSent) {
        throw new Error('Не удалось отправить завершение файла (DataChannel закрыт)');
      }

      const verified = await verifiedPromise;
      item.sha256Actual = verified.receivedSha256;
      item.sha256Ok = verified.ok;
      if (verified.ok) {
        item.status = 'completed';
      } else {
        item.status = 'error';
        item.errorMessage = 'Контрольная сумма SHA-256 не совпала на телефоне';
      }
      this.emitNow();
    } catch (err) {
      if (!ctx.cancelled && item.status !== 'rejected' && item.status !== 'cancelled') {
        item.status = 'error';
        item.stallWarning = undefined;
        item.errorMessage = err instanceof Error ? err.message : 'Ошибка отправки файла';
        item.speedBps = 0;
        item.etaSeconds = null;
        this.emitNow();
      }
    } finally {
      this.outgoingContexts.delete(ctx.transferId);
    }
  }

  // --- Incoming Transfers (Phone -> PC) ---

  private async handleDataChannelControl(msg: DataChannelControlMessage): Promise<void> {
    switch (msg.type) {
      case 'file:offer': {
        await this.onIncomingFileOffer(msg);
        break;
      }

      case 'file:accept': {
        const ctx = this.outgoingContexts.get(msg.transferId);
        ctx?.resolveAccept?.(msg.resumeOffset);
        break;
      }

      case 'file:reject': {
        const ctx = this.outgoingContexts.get(msg.transferId);
        const item = this.transfers.get(msg.transferId);
        if (item) {
          item.status = 'rejected';
          item.errorMessage = `Отклонено получателем (${msg.reason})`;
          item.speedBps = 0;
          item.etaSeconds = null;
        }
        if (ctx) {
          ctx.cancelled = true;
          ctx.rejectAccept?.(new Error('Отклонено получателем'));
          this.outgoingContexts.delete(msg.transferId);
        }
        this.emitNow();
        break;
      }

      case 'file:complete': {
        await this.onIncomingFileComplete(msg.transferId, msg.sha256);
        break;
      }

      case 'file:verified': {
        const ctx = this.outgoingContexts.get(msg.transferId);
        ctx?.resolveVerified?.(msg.ok, msg.receivedSha256);
        break;
      }

      case 'file:cancel': {
        this.handleRemoteCancel(msg.transferId, msg.reason);
        break;
      }

      default:
        break;
    }
  }

  private async onIncomingFileOffer(offer: FileOfferMessage): Promise<void> {
    const existingIncomplete = await getIncompleteTransfer(offer.fileName, offer.fileSize);
    const resumableBytes =
      existingIncomplete && existingIncomplete.bytesReceived > 0 && existingIncomplete.bytesReceived < offer.fileSize
        ? existingIncomplete.bytesReceived
        : 0;

    const item: TransferItem = {
      transferId: offer.transferId,
      direction: 'incoming',
      fileName: offer.fileName,
      relativePath: offer.relativePath || offer.fileName,
      fileSize: offer.fileSize,
      bytesTransferred: 0,
      resumeOffset: 0,
      speedBps: 0,
      etaSeconds: null,
      status: 'awaiting_accept',
      resumableBytes: resumableBytes > 0 ? resumableBytes : undefined,
      storageMode: supportsSaveFilePicker() ? 'fs_disk' : 'blob_memory',
      createdAt: Date.now(),
    };

    const ctx: IncomingContext = {
      offer,
      storageMode: item.storageMode,
      expectedWriteOffset: 0,
      bytesReceived: 0,
      flushedBytes: 0,
      resumeOffset: 0,
      lastDbPersistBytes: 0,
      pendingChunks: [],
      pendingBytes: 0,
      pendingStartOffset: 0,
      writeChain: Promise.resolve(),
      cancelled: false,
      startedAt: Date.now(),
    };

    this.transfers.set(offer.transferId, item);
    this.incomingContexts.set(offer.transferId, ctx);
    this.emitNow();

    // Если пользователь заранее выбрал папку автосохранения — принимаем сразу (с авто-докачкой, если есть запись)
    if (this.autoSaveDir) {
      const hasPerm = await verifyHandlePermission(this.autoSaveDir, 'readwrite', false);
      if (hasPerm) {
        try {
          const handle = await resolveFileHandleInDirectory(
            this.autoSaveDir,
            offer.relativePath,
            offer.fileName
          );
          const diskFile = await handle.getFile();
          const shouldResume =
            existingIncomplete &&
            diskFile.size > 0 &&
            diskFile.size < offer.fileSize &&
            existingIncomplete.bytesReceived > 0;
          const resumeOffset = shouldResume
            ? Math.min(existingIncomplete.bytesReceived, diskFile.size)
            : 0;

          await this.beginIncomingStream(ctx, item, handle, resumeOffset);
          return;
        } catch {
          // Если авто-сохранение в папку не удалось — оставляем на ручное подтверждение
        }
      }
    }
  }

  public async acceptIncomingTransfer(
    transferId: string,
    mode: 'save_as' | 'resume' | 'blob'
  ): Promise<void> {
    const ctx = this.incomingContexts.get(transferId);
    const item = this.transfers.get(transferId);
    if (!ctx || !item || item.status !== 'awaiting_accept') {
      return;
    }

    try {
      if (mode === 'blob') {
        if (ctx.offer.fileSize >= FALLBACK_BLOB_MAX_BYTES) {
          throw new Error('Файлы от 200 МБ требуют Chrome/Edge с записью на диск');
        }
        ctx.storageMode = 'blob_memory';
        item.storageMode = 'blob_memory';
        ctx.blobChunks = [];
        ctx.hasher = await createSHA256();
        ctx.hasher.init();
        ctx.lastByteActivityAt = Date.now();
        item.status = 'transferring';
        item.stallWarning = undefined;
        this.speedTrackers.set(transferId, { lastTime: performance.now(), lastBytes: 0 });
        const sent = this.sendControl({ type: 'file:accept', transferId, resumeOffset: 0 });
        if (!sent) {
          ctx.cancelled = true;
          ctx.blobChunks = undefined;
          item.status = 'error';
          item.errorMessage =
            'Не удалось отправить подтверждение (file:accept): канал DataChannel не открыт';
          this.incomingContexts.delete(transferId);
          this.emitNow();
          return;
        }
        this.ensureStallMonitor();
        this.emitNow();
        return;
      }

      if (!supportsSaveFilePicker()) {
        if (ctx.offer.fileSize < FALLBACK_BLOB_MAX_BYTES) {
          await this.acceptIncomingTransfer(transferId, 'blob');
          return;
        }
        throw new Error('Браузер не поддерживает прямую запись на диск для файлов >= 200 МБ');
      }

      if (mode === 'resume') {
        const record = await getIncompleteTransfer(ctx.offer.fileName, ctx.offer.fileSize);
        let handle = record?.handle;
        if (handle) {
          const granted = await verifyHandlePermission(handle, 'readwrite', true);
          if (!granted) handle = undefined;
        }
        const resolvedHandle =
          handle ??
          (await window.showSaveFilePicker!({
            suggestedName: sanitizeFileName(ctx.offer.fileName),
          }));
        const diskFile = await resolvedHandle.getFile();
        const resumeOffset =
          record && diskFile.size > 0
            ? Math.min(record.bytesReceived, diskFile.size, ctx.offer.fileSize)
            : 0;
        await this.beginIncomingStream(ctx, item, resolvedHandle, resumeOffset);
        return;
      }

      const handle = await window.showSaveFilePicker!({
        suggestedName: sanitizeFileName(ctx.offer.fileName),
      });
      await this.beginIncomingStream(ctx, item, handle, 0);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return; // Пользователь закрыл системный диалог выбора файла — оставляем в ожидании
      }
      item.status = 'error';
      item.errorMessage = err instanceof Error ? err.message : 'Не удалось открыть файл для записи';
      this.emitNow();
      this.sendControl({ type: 'file:reject', transferId, reason: 'disk_open_failed' });
      this.incomingContexts.delete(transferId);
    }
  }

  private async beginIncomingStream(
    ctx: IncomingContext,
    item: TransferItem,
    handle: FileSystemFileHandle,
    resumeOffset: number
  ): Promise<void> {
    ctx.storageMode = 'fs_disk';
    item.storageMode = 'fs_disk';
    ctx.handle = handle;
    ctx.resumeOffset = resumeOffset;
    ctx.bytesReceived = resumeOffset;
    ctx.flushedBytes = resumeOffset;
    ctx.expectedWriteOffset = resumeOffset;
    ctx.lastDbPersistBytes = resumeOffset;
    ctx.pendingChunks = [];
    ctx.pendingBytes = 0;
    ctx.pendingStartOffset = resumeOffset;
    item.resumeOffset = resumeOffset;
    item.bytesTransferred = resumeOffset;

    if (resumeOffset > 0) {
      item.status = 'hashing_prefix';
      this.emitNow();
      const existingFile = await handle.getFile();
      ctx.hasher = await createHasherFromPrefix(
        existingFile,
        resumeOffset,
        (hashed) => {
          item.bytesTransferred = hashed;
          this.emitThrottled();
        },
        () => ctx.cancelled
      );
      if (ctx.cancelled) return;
      ctx.writable = await handle.createWritable({ keepExistingData: true });
      await ctx.writable.seek(resumeOffset);
    } else {
      ctx.hasher = await createSHA256();
      ctx.hasher.init();
      ctx.writable = await handle.createWritable({ keepExistingData: false });
    }

    await saveIncompleteTransfer({
      key: makeTransferKey(ctx.offer.fileName, ctx.offer.fileSize),
      transferId: ctx.offer.transferId,
      fileName: ctx.offer.fileName,
      relativePath: ctx.offer.relativePath,
      fileSize: ctx.offer.fileSize,
      bytesReceived: resumeOffset,
      updatedAt: Date.now(),
      handle,
    });
    await this.refreshIncompleteRecords();

    ctx.lastByteActivityAt = Date.now();
    item.status = 'transferring';
    item.stallWarning = undefined;
    this.speedTrackers.set(ctx.offer.transferId, {
      lastTime: performance.now(),
      lastBytes: resumeOffset,
    });

    const sent = this.sendControl({
      type: 'file:accept',
      transferId: ctx.offer.transferId,
      resumeOffset,
    });
    if (!sent) {
      ctx.cancelled = true;
      if (ctx.writable) {
        await ctx.writable.close().catch(() => {});
        ctx.writable = undefined;
      }
      item.status = 'error';
      item.errorMessage =
        'Не удалось отправить подтверждение (file:accept): канал DataChannel не открыт';
      this.incomingContexts.delete(ctx.offer.transferId);
      this.emitNow();
      return;
    }

    this.ensureStallMonitor();
    this.emitNow();
  }

  public rejectIncomingTransfer(transferId: string, reason = 'user_declined'): void {
    const ctx = this.incomingContexts.get(transferId);
    const item = this.transfers.get(transferId);
    if (ctx) {
      ctx.cancelled = true;
      this.incomingContexts.delete(transferId);
    }
    if (item) {
      item.status = 'rejected';
      item.stallWarning = undefined;
      item.errorMessage = 'Отклонено пользователем';
    }
    this.sendControl({ type: 'file:reject', transferId, reason });
    this.emitNow();
  }

  private handleBinaryChunk(buffer: ArrayBuffer): void {
    let decoded: ReturnType<typeof decodeChunkPacket>;
    try {
      decoded = decodeChunkPacket(buffer);
    } catch (err) {
      console.warn(
        '[P2P] Failed to decode binary chunk:',
        err,
        'byteLength=',
        buffer.byteLength
      );
      this.lastError = `Ошибка декодирования входящего чанка (${buffer.byteLength} Б): ${
        err instanceof Error ? err.message : String(err)
      }`;
      this.emitThrottled();
      return;
    }

    const ctx = this.incomingContexts.get(decoded.transferId);
    const item = this.transfers.get(decoded.transferId);
    if (!ctx || !item) {
      console.warn(
        '[P2P] Received binary chunk for unknown transferId:',
        decoded.transferId,
        'offset=',
        decoded.byteOffset,
        'len=',
        decoded.payload.byteLength
      );
      return;
    }
    if (ctx.cancelled || !ctx.hasher) {
      console.warn(
        '[P2P] Ignored binary chunk for inactive transfer:',
        decoded.transferId,
        'cancelled=',
        ctx.cancelled,
        'hasHasher=',
        Boolean(ctx.hasher)
      );
      return;
    }

    const payloadCopy = new Uint8Array(decoded.payload.byteLength);
    payloadCopy.set(decoded.payload);
    const chunkOffset = decoded.byteOffset;

    ctx.writeChain = ctx.writeChain
      .then(async () => {
        if (ctx.cancelled || !ctx.hasher) return;

        if (
          ctx.pendingBytes > 0 &&
          chunkOffset !== ctx.pendingStartOffset + ctx.pendingBytes
        ) {
          await this.flushIncomingBuffer(ctx);
        }

        if (ctx.pendingBytes === 0) {
          ctx.pendingStartOffset = chunkOffset;
        }
        ctx.pendingChunks.push(payloadCopy);
        ctx.pendingBytes += payloadCopy.byteLength;

        ctx.hasher.update(payloadCopy);
        ctx.bytesReceived = Math.max(ctx.bytesReceived, chunkOffset + payloadCopy.byteLength);
        ctx.lastByteActivityAt = Date.now();
        item.stallWarning = undefined;

        if (ctx.pendingBytes >= WRITE_BATCH_BYTES) {
          await this.flushIncomingBuffer(ctx);
          if (
            ctx.handle &&
            ctx.flushedBytes - ctx.lastDbPersistBytes >= 2 * 1024 * 1024
          ) {
            ctx.lastDbPersistBytes = ctx.flushedBytes;
            void saveIncompleteTransfer({
              key: makeTransferKey(ctx.offer.fileName, ctx.offer.fileSize),
              transferId: ctx.offer.transferId,
              fileName: ctx.offer.fileName,
              relativePath: ctx.offer.relativePath,
              fileSize: ctx.offer.fileSize,
              bytesReceived: ctx.flushedBytes,
              updatedAt: Date.now(),
              handle: ctx.handle,
            });
          }
        }

        this.updateTransferMetrics(ctx.offer.transferId, ctx.bytesReceived, ctx.offer.fileSize);
        this.emitThrottled();
      })
      .catch((err) => {
        ctx.cancelled = true;
        item.status = 'error';
        item.stallWarning = undefined;
        item.errorMessage = err instanceof Error ? err.message : 'Ошибка записи на диск';
        this.emitNow();
        this.sendControl({
          type: 'file:cancel',
          transferId: ctx.offer.transferId,
          reason: 'write_error',
        });
      });
  }

  private async onIncomingFileComplete(transferId: string, expectedSha256: string): Promise<void> {
    const ctx = this.incomingContexts.get(transferId);
    const item = this.transfers.get(transferId);
    if (!ctx || !item) return;

    item.status = 'verifying';
    item.stallWarning = undefined;
    item.sha256Expected = expectedSha256;
    item.speedBps = 0;
    item.etaSeconds = null;
    this.emitNow();

    try {
      await ctx.writeChain;
      if (ctx.cancelled) return;

      await this.flushIncomingBuffer(ctx);

      if (ctx.storageMode === 'fs_disk' && ctx.writable) {
        await ctx.writable.close();
        ctx.writable = undefined;
      } else if (ctx.storageMode === 'blob_memory' && ctx.blobChunks) {
        const blob = new Blob(ctx.blobChunks as BlobPart[]);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = sanitizeFileName(ctx.offer.fileName);
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      }

      const receivedSha256 = ctx.hasher ? ctx.hasher.digest('hex') : '';
      const ok = receivedSha256.toLowerCase() === expectedSha256.toLowerCase();

      item.sha256Actual = receivedSha256;
      item.sha256Ok = ok;

      if (ok) {
        await deleteIncompleteTransfer(ctx.offer.fileName, ctx.offer.fileSize);
        await this.refreshIncompleteRecords();
        item.status = 'completed';
      } else {
        item.status = 'error';
        item.errorMessage = 'Ошибка целостности: SHA-256 не совпадает';
      }

      this.sendControl({
        type: 'file:verified',
        transferId,
        ok,
        receivedSha256,
      });
    } catch (err) {
      item.status = 'error';
      item.errorMessage = err instanceof Error ? err.message : 'Ошибка финализации файла';
    } finally {
      this.incomingContexts.delete(transferId);
      this.emitNow();
    }
  }

  // --- Cancel Transfer ---

  public cancelTransfer(transferId: string, reason = 'user_cancelled'): void {
    const item = this.transfers.get(transferId);
    if (!item) return;

    const outCtx = this.outgoingContexts.get(transferId);
    if (outCtx) {
      outCtx.cancelled = true;
      outCtx.rejectAccept?.(new Error('Отменено пользователем'));
      outCtx.rejectVerified?.(new Error('Отменено пользователем'));
      this.outgoingContexts.delete(transferId);
    }

    const inCtx = this.incomingContexts.get(transferId);
    if (inCtx) {
      this.finalizeAbortedIncoming(transferId, inCtx);
      this.incomingContexts.delete(transferId);
    }

    item.status = 'cancelled';
    item.stallWarning = undefined;
    item.speedBps = 0;
    item.etaSeconds = null;
    item.errorMessage = 'Отменено пользователем';

    this.sendControl({ type: 'file:cancel', transferId, reason });
    this.emitNow();
  }

  private handleRemoteCancel(transferId: string, reason: string): void {
    const item = this.transfers.get(transferId);
    if (!item) return;

    const outCtx = this.outgoingContexts.get(transferId);
    if (outCtx) {
      outCtx.cancelled = true;
      outCtx.rejectAccept?.(new Error(reason));
      outCtx.rejectVerified?.(new Error(reason));
      this.outgoingContexts.delete(transferId);
    }

    const inCtx = this.incomingContexts.get(transferId);
    if (inCtx) {
      this.finalizeAbortedIncoming(transferId, inCtx);
      this.incomingContexts.delete(transferId);
    }

    const cleanReason = typeof reason === 'string' && reason.trim() ? reason.trim() : 'причина не указана';
    item.status = 'cancelled';
    item.stallWarning = undefined;
    item.speedBps = 0;
    item.etaSeconds = null;
    item.errorMessage = `Отменено телефоном (${cleanReason})`;
    this.emitNow();
  }
}
