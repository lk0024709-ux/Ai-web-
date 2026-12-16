/**
 * Agent run routes: CRUD, SSE event stream, controls, workspace files.
 */
import { Router } from 'express';
import { z } from 'zod';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { AgentRun } from '@nexus/shared-types';
import type { AppContext } from '../context.js';
import { sse } from '../middleware.js';

const createRunSchema = z.object({
  objective: z.string().min(3).max(4000),
  provider: z.enum(['nvidia', 'groq', 'mock']).optional(),
  model: z.string().max(200).optional(),
  autonomy: z.enum(['supervised', 'semi', 'full']).optional(),
});

const controlSchema = z.object({
  action: z.enum(['start', 'pause', 'resume', 'stop', 'retry', 'approve', 'reject']),
});

export function agentRoutes(ctx: AppContext): Router {
  const r = Router();

  /** POST /api/agent/runs */
  r.post('/agent/runs', async (req, res) => {
    const parsed = createRunSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', code: 'validation', details: parsed.error.flatten() });
      return;
    }
    const settings = await ctx.repo.getSettings(req.userId);
    const run = await ctx.repo.audit({
      userId: req.userId,
      action: 'run_create',
      detail: parsed.data.objective.slice(0, 200),
    }).then(() => ctx.engine.createRun(req.userId, parsed.data, settings));
    res.status(201).json({ run: publicRun(run) });
  });

  /** GET /api/agent/runs */
  r.get('/agent/runs', async (req, res) => {
    const runs = await ctx.repo.listRuns(req.userId);
    res.json({ runs: runs.map(publicRun) });
  });

  /** GET /api/agent/runs/:id — full snapshot (browser refresh recovery) */
  r.get('/agent/runs/:id', async (req, res) => {
    const run = await ctx.repo.getRun(req.userId, req.params.id!);
    if (!run) {
      res.status(404).json({ error: 'not found', code: 'not_found' });
      return;
    }
    res.json({ run });
  });

  /** GET /api/agent/runs/:id/events — SSE replay from ?since= then live updates */
  r.get('/agent/runs/:id/events', async (req, res) => {
    const runId = req.params.id!;
    const run = await ctx.repo.getRun(req.userId, runId);
    if (!run) {
      res.status(404).json({ error: 'not found', code: 'not_found' });
      return;
    }
    const since = Number(req.query.since ?? 0) || 0;
    const out = sse(res);

    // replay persisted events
    for (const ev of run.events) {
      if (ev.seq > since) out.send({ kind: 'event', event: ev });
    }
    out.send({ kind: 'snapshot', run: publicRun(run) });

    const unsubscribe = ctx.engine.subscribe(runId, (fresh) => {
      const lastSent = fresh.events.filter((e) => e.seq > since);
      for (const ev of lastSent) out.send({ kind: 'event', event: ev });
      out.send({ kind: 'snapshot', run: publicRun(fresh) });
    });

    const heartbeat = setInterval(() => out.comment('ping'), 15_000);
    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
      out.close();
    });
  });

  /** POST /api/agent/runs/:id/control — start/pause/resume/stop/retry/approve/reject */
  r.post('/agent/runs/:id/control', async (req, res) => {
    const parsed = controlSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid action', code: 'validation' });
      return;
    }
    try {
      const run = await ctx.engine.control(req.userId, req.params.id!, parsed.data.action);
      await ctx.repo.audit({
        userId: req.userId,
        runId: run.id,
        action: `run_${parsed.data.action}`,
        detail: run.objective.slice(0, 200),
      });
      res.json({ run: publicRun(run) });
    } catch (err) {
      res.status(404).json({ error: (err as Error).message, code: 'control_failed' });
    }
  });

  /** GET /api/agent/runs/:id/files — workspace file listing */
  r.get('/agent/runs/:id/files', async (req, res) => {
    const run = await ctx.repo.getRun(req.userId, req.params.id!);
    if (!run) {
      res.status(404).json({ error: 'not found', code: 'not_found' });
      return;
    }
    const root = ctx.workspaceRoot(run.id);
    const files = await listFiles(root, root);
    res.json({ files });
  });

  /** GET /api/agent/runs/:id/file?path=... — read a workspace file (path-jail) */
  r.get('/agent/runs/:id/file', async (req, res) => {
    const run = await ctx.repo.getRun(req.userId, req.params.id!);
    if (!run) {
      res.status(404).json({ error: 'not found', code: 'not_found' });
      return;
    }
    const rel = String(req.query.path ?? '');
    const root = path.resolve(ctx.workspaceRoot(run.id));
    const abs = path.resolve(root, rel);
    if (abs !== root && !abs.startsWith(root + path.sep)) {
      res.status(400).json({ error: 'invalid path', code: 'path_escape' });
      return;
    }
    try {
      const stat = await fs.stat(abs);
      if (stat.isDirectory()) {
        res.json({ path: rel, type: 'dir', files: await listFiles(abs, root) });
        return;
      }
      const buf = await fs.readFile(abs);
      const isText = !buf.subarray(0, 4096).includes(0);
      res.json({
        path: rel,
        type: 'file',
        size: stat.size,
        content: isText ? buf.toString('utf8').slice(0, 500_000) : null,
        encoding: isText ? 'utf8' : 'binary',
      });
    } catch {
      res.status(404).json({ error: 'file not found', code: 'not_found' });
    }
  });

  /** GET /api/agent/runs/:id/preview/* — static preview of workspace site */
  r.get('/agent/runs/:id/preview/*', async (req, res) => {
    const run = await ctx.repo.getRun(req.userId, req.params.id!);
    if (!run) {
      res.status(404).json({ error: 'not found', code: 'not_found' });
      return;
    }
    const rel = (req.params as unknown as Record<string, string>)['0'] ?? 'index.html';
    const root = path.resolve(ctx.workspaceRoot(run.id));
    const abs = path.resolve(root, rel);
    if (!abs.startsWith(root + path.sep)) {
      res.status(400).json({ error: 'invalid path', code: 'path_escape' });
      return;
    }
    try {
      const data = await fs.readFile(abs);
      res.type(path.extname(abs) || '.html').send(data);
    } catch {
      res.status(404).send('not found');
    }
  });

  /** GET /api/agent/runs/:id/download — ZIP the workspace */
  r.get('/agent/runs/:id/download', async (req, res) => {
    const run = await ctx.repo.getRun(req.userId, req.params.id!);
    if (!run) {
      res.status(404).json({ error: 'not found', code: 'not_found' });
      return;
    }
    const ctxTool = ctx.makeToolContext({
      runId: run.id,
      userId: run.userId,
      settings: await ctx.repo.getSettings(req.userId),
      signal: AbortSignal.timeout(60_000),
    });
    const result = await ctx.registry.execute(ctxTool, 'archive.zip', { name: 'nexus-workspace' });
    if (!result.ok) {
      res.status(500).json({ error: result.error, code: 'zip_failed' });
      return;
    }
    const zipAbs = path.join(ctx.workspaceRoot(run.id), 'nexus-workspace.zip');
    const data = await fs.readFile(zipAbs);
    res.setHeader('content-type', 'application/zip');
    res.setHeader('content-disposition', 'attachment; filename="nexus-workspace.zip"');
    res.send(data);
  });

  return r;
}

/** Strip heavy fields from run listings (events/logs stay on detail view). */
function publicRun(run: AgentRun) {
  return {
    ...run,
    events: run.events.slice(-100),
    logs: run.logs.slice(-100),
  };
}

async function listFiles(dir: string, root: string): Promise<{ path: string; type: 'file' | 'dir'; size?: number }[]> {
  const out: { path: string; type: 'file' | 'dir'; size?: number }[] = [];
  async function walk(d: string, depth: number) {
    if (depth > 8 || out.length > 500) return;
    const entries = await fs.readdir(d, { withFileTypes: true }).catch(() => []);
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const full = path.join(d, e.name);
      const rel = path.relative(root, full);
      if (e.isDirectory()) {
        out.push({ path: rel, type: 'dir' });
        await walk(full, depth + 1);
      } else {
        const stat = await fs.stat(full).catch(() => null);
        out.push({ path: rel, type: 'file', size: stat?.size });
      }
    }
  }
  await walk(dir, 0);
  return out;
}
