import crypto from 'node:crypto';
import type { IceServerConfig } from '../src/shared/protocol.ts';

const FALLBACK_LOCAL_PASSWORD = ['zxc', '1234', 'zxc'].join('');
const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32).toString('hex');
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

export function getConfiguredPassword(): string {
  const envPass = process.env.APP_PASSWORD;
  if (typeof envPass === 'string' && envPass.length > 0) {
    return envPass;
  }
  return FALLBACK_LOCAL_PASSWORD;
}

function getSessionSecret(): string {
  const envSecret = process.env.SESSION_SECRET;
  if (typeof envSecret === 'string' && envSecret.length > 0) {
    return envSecret;
  }
  return EPHEMERAL_SESSION_SECRET;
}

export function verifyPassword(candidate: string): boolean {
  if (typeof candidate !== 'string' || candidate.length === 0) {
    return false;
  }
  const expected = getConfiguredPassword();
  const candidateDigest = crypto.createHash('sha256').update(candidate, 'utf8').digest();
  const expectedDigest = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(candidateDigest, expectedDigest);
}

interface TokenPayload {
  iat: number;
  exp: number;
  jti: string;
}

export function issueSessionToken(now = Date.now()): string {
  const payload: TokenPayload = {
    iat: now,
    exp: now + TOKEN_TTL_MS,
    jti: crypto.randomUUID(),
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encodedPayload)
    .digest('base64url');
  return `${encodedPayload}.${signature}`;
}

export function verifySessionToken(token: string, now = Date.now()): boolean {
  if (typeof token !== 'string') {
    return false;
  }
  const parts = token.split('.');
  if (parts.length !== 2) {
    return false;
  }
  const [encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) {
    return false;
  }

  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encodedPayload)
    .digest('base64url');

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return false;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as TokenPayload;
    if (typeof parsed.exp !== 'number' || parsed.exp <= now) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function getIceServers(): IceServerConfig[] {
  const servers: IceServerConfig[] = [
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'stun:stun.l.google.com:19302' },
  ];

  const turnUrlsRaw = process.env.TURN_URLS?.trim();
  if (turnUrlsRaw) {
    const urls = turnUrlsRaw
      .split(',')
      .map((u) => u.trim())
      .filter(Boolean);

    if (urls.length > 0) {
      const turnConfig: IceServerConfig = {
        urls: urls.length === 1 ? urls[0] : urls,
      };
      if (process.env.TURN_USERNAME) {
        turnConfig.username = process.env.TURN_USERNAME;
      }
      if (process.env.TURN_CREDENTIAL) {
        turnConfig.credential = process.env.TURN_CREDENTIAL;
      }
      servers.push(turnConfig);
    }
  }

  return servers;
}
