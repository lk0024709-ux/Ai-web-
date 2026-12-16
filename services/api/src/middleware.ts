/**
 * Middleware: auth (optional bearer token), rate limiting, audit helper.
 * User isolation: every request carries a resolved userId (token-derived
 * or 'local' in dev mode) and all repository access is scoped by it.
 */
import type { NextFunction, Request, Response } from 'express';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      userId: string;
    }
  }
}

export function authMiddleware(authMode: string, appToken: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (authMode !== 'token' || !appToken) {
      req.userId = 'local';
      next();
      return;
    }
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    const provided = token || (req.headers['x-app-token'] as string | undefined) || '';
    if (provided === appToken) {
      // In token mode, allow client to scope data by x-user-id (default 'local')
      req.userId = (req.headers['x-user-id'] as string | undefined)?.slice(0, 64) || 'local';
      next();
      return;
    }
    res.status(401).json({ error: 'Unauthorized', code: 'unauthorized' });
  };
}

/** Simple in-memory token bucket per user. */
export class RateLimiter {
  private buckets = new Map<string, { tokens: number; last: number }>();

  constructor(
    private capacity: number,
    private refillPerMin: number,
  ) {}

  check(key: string): boolean {
    const now = Date.now();
    let b = this.buckets.get(key);
    if (!b) {
      b = { tokens: this.capacity, last: now };
      this.buckets.set(key, b);
    }
    const elapsedMin = (now - b.last) / 60_000;
    b.tokens = Math.min(this.capacity, b.tokens + elapsedMin * this.refillPerMin);
    b.last = now;
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }
}

export function rateLimit(limiter: RateLimiter) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (limiter.check(req.userId || req.ip || 'anon')) {
      next();
    } else {
      res.status(429).json({ error: 'Rate limit exceeded', code: 'rate_limited' });
    }
  };
}

/** SSE response helper with heartbeat. */
export function sse(res: Response): {
  send: (event: unknown) => void;
  comment: (text: string) => void;
  close: () => void;
} {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  res.flushHeaders?.();
  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      /* closed */
    }
  }, 15_000);
  return {
    send(event: unknown) {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    },
    comment(text: string) {
      res.write(`: ${text}\n\n`);
    },
    close() {
      clearInterval(heartbeat);
      try {
        res.end();
      } catch {
        /* already closed */
      }
    },
  };
}
