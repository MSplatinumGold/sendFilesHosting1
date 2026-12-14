import http from 'node:http';
import express from 'express';
import helmet from 'helmet';
import { getIceServers, issueSessionToken, verifyPassword } from './auth.ts';
import { attachSignalingServer, type SignalingController } from './signaling.ts';

export interface AppServerOptions {
  wsAuthTimeoutMs?: number;
}

export interface AppServerBundle {
  app: express.Express;
  httpServer: http.Server;
  signaling: SignalingController;
  close: () => Promise<void>;
}

export function createAppServer(options: AppServerOptions = {}): AppServerBundle {
  const app = express();

  app.set('trust proxy', 1);
  app.use(
    helmet({
      contentSecurityPolicy: false,
      frameguard: false,
      crossOriginEmbedderPolicy: false,
    })
  );
  app.use(express.json({ limit: '32kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      timestamp: Date.now(),
    });
  });

  app.post('/api/auth', (req, res) => {
    const password = req.body?.password;
    if (typeof password !== 'string' || !verifyPassword(password)) {
      res.status(401).json({ error: 'Invalid password' });
      return;
    }

    res.json({
      token: issueSessionToken(),
      iceServers: getIceServers(),
    });
  });

  const httpServer = http.createServer(app);
  const signaling = attachSignalingServer(httpServer, options.wsAuthTimeoutMs);

  const close = async (): Promise<void> => {
    await signaling.close();
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
    });
  };

  return { app, httpServer, signaling, close };
}
