/**
 * Express app assembly.
 */
import express from 'express';
import cors from 'cors';
import type { AppContext } from './context.js';
import { authMiddleware, RateLimiter, rateLimit } from './middleware.js';
import { chatRoutes } from './routes/chat.js';
import { agentRoutes } from './routes/agent.js';
import { metaRoutes } from './routes/meta.js';

export function createApp(ctx: AppContext, env: NodeJS.ProcessEnv = process.env): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(
    cors({
      origin: env.WEB_ORIGIN ? env.WEB_ORIGIN.split(',') : true,
      credentials: false,
    }),
  );
  app.use(express.json({ limit: '2mb' }));

  const authMode = env.AUTH_MODE ?? 'off';
  app.use('/api', authMiddleware(authMode, env.APP_TOKEN ?? ''));

  const limiter = new RateLimiter(
    Number(env.RATE_LIMIT_PER_MIN ?? 60) * 2,
    Number(env.RATE_LIMIT_PER_MIN ?? 60),
  );
  app.use('/api', rateLimit(limiter));

  app.use('/api', metaRoutes(ctx));
  app.use('/api', chatRoutes(ctx));
  app.use('/api', agentRoutes(ctx));

  // 404
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found', code: 'not_found' });
  });

  // Error handler
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('[api]', err);
    res.status(500).json({ error: 'Internal server error', code: 'internal' });
  });

  return app;
}
