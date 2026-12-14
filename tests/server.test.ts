import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createAppServer, type AppServerBundle } from '../server/app.ts';

function connectWs(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function nextJsonMessage(ws: WebSocket): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const onMessage = (raw: Buffer | string) => {
      cleanup();
      resolve(JSON.parse(raw.toString()) as Record<string, unknown>);
    };
    const onClose = () => {
      cleanup();
      reject(new Error('WebSocket closed before message arrived'));
    };
    const cleanup = () => {
      ws.off('message', onMessage);
      ws.off('close', onClose);
    };
    ws.on('message', onMessage);
    ws.on('close', onClose);
  });
}

describe('Signaling server auth and WebSocket routing', () => {
  let bundle: AppServerBundle | null = null;
  let baseUrl = '';
  let wsUrl = '';
  const prevEnv = { ...process.env };

  beforeEach(async () => {
    process.env.APP_PASSWORD = 'test-secret-password';
    process.env.SESSION_SECRET = 'test-hmac-secret';
    delete process.env.TURN_URLS;
    delete process.env.TURN_USERNAME;
    delete process.env.TURN_CREDENTIAL;

    bundle = createAppServer({ wsAuthTimeoutMs: 250 });
    await new Promise<void>((resolve) => {
      bundle!.httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = bundle.httpServer.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Unexpected server address');
    }
    baseUrl = `http://127.0.0.1:${addr.port}`;
    wsUrl = `ws://127.0.0.1:${addr.port}/ws`;
  });

  afterEach(async () => {
    if (bundle) {
      await bundle.close();
      bundle = null;
    }
    process.env = { ...prevEnv };
  });

  it('verifies password on POST /api/auth and returns STUN + optional TURN iceServers', async () => {
    const badRes = await fetch(`${baseUrl}/api/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'wrong' }),
    });
    expect(badRes.status).toBe(401);
    expect(await badRes.json()).toEqual({ error: 'Invalid password' });

    process.env.TURN_URLS = 'turn:turn.example.com:3478,turns:turn.example.com:5349';
    process.env.TURN_USERNAME = 'alice';
    process.env.TURN_CREDENTIAL = 's3cr3t';

    const okRes = await fetch(`${baseUrl}/api/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'test-secret-password' }),
    });
    expect(okRes.status).toBe(200);
    const body = (await okRes.json()) as {
      token: string;
      iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }>;
    };
    expect(typeof body.token).toBe('string');
    expect(body.token.length).toBeGreaterThan(20);
    expect(body.iceServers).toEqual([
      { urls: 'stun:stun.cloudflare.com:3478' },
      { urls: 'stun:stun.l.google.com:19302' },
      {
        urls: ['turn:turn.example.com:3478', 'turns:turn.example.com:5349'],
        username: 'alice',
        credential: 's3cr3t',
      },
    ]);
  });

  it('closes WebSocket if auth is not sent within timeout', async () => {
    const ws = await connectWs(wsUrl);
    const msgPromise = nextJsonMessage(ws);
    const closeCodePromise = new Promise<number>((resolve) => {
      ws.once('close', (code) => resolve(code));
    });

    const msg = await msgPromise;
    expect(msg.type).toBe('auth:error');
    const code = await closeCodePromise;
    expect(code).toBe(1008);
  });

  it('handles ping/pong, pc:register -> pc:list broadcast, and targeted rtc:* routing', async () => {
    const authRes = await fetch(`${baseUrl}/api/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'test-secret-password' }),
    });
    const { token } = (await authRes.json()) as { token: string };

    const pcId = '11111111-1111-4111-8111-111111111111';
    const phoneId = '22222222-2222-4222-8222-222222222222';
    const bystanderPhoneId = '33333333-3333-4333-8333-333333333333';

    // Connect PC
    const pcWs = await connectWs(wsUrl);
    const pcAuthPromise = nextJsonMessage(pcWs);
    pcWs.send(JSON.stringify({ type: 'auth', token, role: 'pc', peerId: pcId }));
    expect(await pcAuthPromise).toEqual({ type: 'auth:ok', peerId: pcId });

    // Ping/Pong
    const pongPromise = nextJsonMessage(pcWs);
    pcWs.send(JSON.stringify({ type: 'ping', ts: 1700000000 }));
    expect(await pongPromise).toEqual({ type: 'pong', ts: 1700000000 });

    // Register PC name
    pcWs.send(JSON.stringify({ type: 'pc:register', pcId, name: 'Office-PC-1' }));

    // Connect Phone 1 -> receives auth:ok then pc:list
    const phoneWs = await connectWs(wsUrl);
    const phoneMsgs: Array<Record<string, unknown>> = [];
    phoneWs.on('message', (d) => phoneMsgs.push(JSON.parse(d.toString())));
    phoneWs.send(JSON.stringify({ type: 'auth', token, role: 'phone', peerId: phoneId }));

    await new Promise((r) => setTimeout(r, 40));
    expect(phoneMsgs[0]).toEqual({ type: 'auth:ok', peerId: phoneId });
    expect(phoneMsgs[1]).toMatchObject({
      type: 'pc:list',
      pcs: [{ pcId, name: 'Office-PC-1' }],
    });

    // Rename PC -> Phone receives updated pc:list
    const listUpdatePromise = nextJsonMessage(phoneWs);
    pcWs.send(JSON.stringify({ type: 'pc:register', pcId, name: 'Office-PC-Renamed' }));
    const listUpdate = await listUpdatePromise;
    expect(listUpdate).toMatchObject({
      type: 'pc:list',
      pcs: [{ pcId, name: 'Office-PC-Renamed' }],
    });

    // Connect bystander phone -> should NOT receive targeted rtc:offer meant for pcId
    const bystanderWs = await connectWs(wsUrl);
    const bystanderMsgs: Array<Record<string, unknown>> = [];
    bystanderWs.on('message', (d) => bystanderMsgs.push(JSON.parse(d.toString())));
    bystanderWs.send(
      JSON.stringify({ type: 'auth', token, role: 'phone', peerId: bystanderPhoneId })
    );
    await new Promise((r) => setTimeout(r, 30));
    const initialBystanderCount = bystanderMsgs.length;

    // Targeted rtc:offer from phone -> PC
    const pcOfferPromise = nextJsonMessage(pcWs);
    const offerMsg = {
      type: 'rtc:offer',
      fromId: phoneId,
      targetId: pcId,
      sessionId: '44444444-4444-4444-8444-444444444444',
      sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n',
    };
    phoneWs.send(JSON.stringify(offerMsg));
    expect(await pcOfferPromise).toEqual(offerMsg);
    expect(bystanderMsgs.length).toBe(initialBystanderCount);

    // PC disconnects -> Phone receives empty pc:list
    const afterDisconnectPromise = nextJsonMessage(phoneWs);
    pcWs.close();
    const afterDisconnect = await afterDisconnectPromise;
    expect(afterDisconnect).toEqual({ type: 'pc:list', pcs: [] });

    phoneWs.close();
    bystanderWs.close();
  });
});
