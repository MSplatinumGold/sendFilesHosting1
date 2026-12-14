import type { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import {
  WS_AUTH_TIMEOUT_MS,
  type PcInfo,
  type PeerRole,
  type WsClientMessage,
  type WsServerMessage,
} from '../src/shared/protocol.ts';
import { verifySessionToken } from './auth.ts';

interface ConnectedPeer {
  ws: WebSocket;
  peerId: string;
  role: PeerRole;
  pcName?: string;
  connectedAt: number;
  isAlive: boolean;
}

export interface SignalingController {
  wss: WebSocketServer;
  close: () => Promise<void>;
}

function sendJson(ws: WebSocket, message: WsServerMessage): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

export function attachSignalingServer(
  httpServer: HttpServer,
  authTimeoutMs = WS_AUTH_TIMEOUT_MS
): SignalingController {
  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws',
    maxPayload: 256 * 1024, // Через сервер идут только JSON-сообщения сигналинга
  });

  const peers = new Map<string, ConnectedPeer>();

  const buildPcList = (): PcInfo[] => {
    const pcs: PcInfo[] = [];
    for (const peer of peers.values()) {
      if (peer.role === 'pc' && peer.pcName) {
        pcs.push({
          pcId: peer.peerId,
          name: peer.pcName,
          connectedAt: peer.connectedAt,
        });
      }
    }
    return pcs.sort((a, b) => a.connectedAt - b.connectedAt);
  };

  const broadcastPcListToPhones = (): void => {
    const listMessage: WsServerMessage = {
      type: 'pc:list',
      pcs: buildPcList(),
    };
    for (const peer of peers.values()) {
      if (peer.role === 'phone') {
        sendJson(peer.ws, listMessage);
      }
    }
  };

  // Периодическая проверка живых WS-соединений (предотвращает зависшие записи ПК)
  const livenessInterval = setInterval(() => {
    for (const peer of peers.values()) {
      if (!peer.isAlive) {
        peer.ws.terminate();
        continue;
      }
      peer.isAlive = false;
      if (peer.ws.readyState === WebSocket.OPEN) {
        peer.ws.ping();
      }
    }
  }, 30000);

  wss.on('connection', (ws) => {
    let currentPeer: ConnectedPeer | null = null;

    const authTimer = setTimeout(() => {
      if (!currentPeer) {
        sendJson(ws, { type: 'auth:error', message: 'Authentication timeout' });
        ws.close(1008, 'Authentication timeout');
      }
    }, authTimeoutMs);

    ws.on('pong', () => {
      if (currentPeer) {
        currentPeer.isAlive = true;
      }
    });

    ws.on('message', (rawData, isBinary) => {
      if (isBinary) {
        return;
      }

      let msg: WsClientMessage;
      try {
        msg = JSON.parse(rawData.toString('utf8')) as WsClientMessage;
      } catch {
        if (!currentPeer) {
          sendJson(ws, { type: 'auth:error', message: 'Invalid JSON payload' });
          ws.close(1008, 'Invalid JSON');
        }
        return;
      }

      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
        return;
      }

      if (!currentPeer) {
        if (msg.type !== 'auth') {
          clearTimeout(authTimer);
          sendJson(ws, { type: 'auth:error', message: 'Authentication required' });
          ws.close(1008, 'Authentication required');
          return;
        }

        const isRoleValid = msg.role === 'pc' || msg.role === 'phone';
        const isPeerIdValid = typeof msg.peerId === 'string' && msg.peerId.trim().length > 0 && msg.peerId.length <= 128;

        if (!isRoleValid || !isPeerIdValid || !verifySessionToken(msg.token)) {
          clearTimeout(authTimer);
          sendJson(ws, { type: 'auth:error', message: 'Invalid token or peer parameters' });
          ws.close(1008, 'Unauthorized');
          return;
        }

        clearTimeout(authTimer);

        const existing = peers.get(msg.peerId);
        if (existing && existing.ws !== ws) {
          existing.ws.close(1000, 'Replaced by new connection');
          peers.delete(msg.peerId);
        }

        currentPeer = {
          ws,
          peerId: msg.peerId,
          role: msg.role,
          connectedAt: Date.now(),
          isAlive: true,
        };
        peers.set(msg.peerId, currentPeer);

        sendJson(ws, { type: 'auth:ok', peerId: msg.peerId });

        if (currentPeer.role === 'phone') {
          sendJson(ws, { type: 'pc:list', pcs: buildPcList() });
        }
        return;
      }

      currentPeer.isAlive = true;

      switch (msg.type) {
        case 'ping': {
          sendJson(ws, {
            type: 'pong',
            ts: typeof msg.ts === 'number' ? msg.ts : Date.now(),
          });
          break;
        }

        case 'pc:register': {
          if (currentPeer.role !== 'pc') {
            return;
          }
          if (msg.pcId !== currentPeer.peerId) {
            return;
          }
          const cleanName = typeof msg.name === 'string' ? msg.name.trim().slice(0, 64) : '';
          currentPeer.pcName = cleanName || 'Office-PC';
          broadcastPcListToPhones();
          break;
        }

        case 'rtc:offer':
        case 'rtc:answer':
        case 'rtc:ice':
        case 'rtc:hangup': {
          if (msg.fromId !== currentPeer.peerId) {
            return;
          }
          if (typeof msg.targetId !== 'string' || !msg.targetId) {
            return;
          }
          const targetPeer = peers.get(msg.targetId);
          if (targetPeer && targetPeer.ws.readyState === WebSocket.OPEN) {
            sendJson(targetPeer.ws, msg);
          } else if (msg.type === 'rtc:offer') {
            sendJson(ws, {
              type: 'rtc:hangup',
              fromId: msg.targetId,
              targetId: currentPeer.peerId,
              sessionId: msg.sessionId,
              reason: 'peer_offline',
            });
          }
          break;
        }

        default:
          break;
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimer);
      if (!currentPeer) {
        return;
      }
      const stored = peers.get(currentPeer.peerId);
      if (stored && stored.ws === ws) {
        peers.delete(currentPeer.peerId);
        if (currentPeer.role === 'pc' && currentPeer.pcName) {
          broadcastPcListToPhones();
        }
      }
    });

    ws.on('error', () => {
      clearTimeout(authTimer);
    });
  });

  const close = (): Promise<void> => {
    clearInterval(livenessInterval);
    for (const client of wss.clients) {
      client.terminate();
    }
    return new Promise((resolve) => {
      wss.close(() => resolve());
    });
  };

  return { wss, close };
}
