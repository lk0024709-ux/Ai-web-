/**
 * Meta routes: provider status, models, settings, memory, usage, health.
 */
import { Router } from 'express';
import { z } from 'zod';
import type { ProviderStatusResponse, UserSettings, Permission } from '@nexus/shared-types';
import { DEFAULT_SETTINGS } from '@nexus/shared-types';
import type { AppContext } from '../context.js';

const settingsSchema = z.object({
  primaryProvider: z.enum(['nvidia', 'groq', 'mock']),
  fallbackProvider: z.enum(['nvidia', 'groq', 'mock']),
  defaultModel: z.string().max(200).optional(),
  autonomy: z.enum(['supervised', 'semi', 'full']),
  toolPermissions: z.object({
    'fs:read': z.boolean(),
    'fs:write': z.boolean(),
    exec: z.boolean(),
    net: z.boolean(),
    github: z.boolean(),
  }),
  theme: z.enum(['dark', 'light', 'system']),
  language: z.string().max(10),
  memoryEnabled: z.boolean(),
});

export function metaRoutes(ctx: AppContext): Router {
  const r = Router();

  /** GET /api/health */
  r.get('/health', (_req, res) => {
    res.json({ ok: true, time: new Date().toISOString() });
  });

  /**
   * GET /api/config — public client config. Never exposes API keys;
   * only booleans + model labels so the UI can badge providers.
   */
  r.get('/config', async (_req, res) => {
    const health = await ctx.router.checkHealth();
    const byId = Object.fromEntries(health.map((h) => [h.provider, h]));
    const configured = ctx.router.healthSnapshot().map((h) => h.provider);
    const status: ProviderStatusResponse = {
      nvidia: {
        configured: configured.includes('nvidia'),
        model: process.env.NVIDIA_MODEL || undefined,
        healthy: byId.nvidia?.healthy ?? false,
        lastError: byId.nvidia?.lastError,
      },
      groq: {
        configured: configured.includes('groq'),
        model: process.env.GROQ_MODEL || undefined,
        healthy: byId.groq?.healthy ?? false,
        lastError: byId.groq?.lastError,
      },
      mock: { enabled: configured.includes('mock') },
    };
    res.json({
      providers: status,
      authMode: process.env.AUTH_MODE ?? 'off',
      defaultTaskKind: 'conversation',
    });
  });

  /** GET /api/models — available models from configured providers */
  r.get('/models', async (_req, res) => {
    const models: { id: string; provider: string; label: string; capabilities: string[] }[] = [];
    const health = await ctx.router.checkHealth();
    for (const h of health) {
      if (!h.healthy) continue;
      if (h.provider === 'nvidia' && process.env.NVIDIA_MODEL) {
        models.push({
          id: process.env.NVIDIA_MODEL,
          provider: 'nvidia',
          label: `NVIDIA ${process.env.NVIDIA_MODEL}`,
          capabilities: ['reasoning', 'coding', 'research'],
        });
      }
      if (h.provider === 'groq' && process.env.GROQ_MODEL) {
        models.push({
          id: process.env.GROQ_MODEL,
          provider: 'groq',
          label: `Groq ${process.env.GROQ_MODEL}`,
          capabilities: ['conversation', 'summarization', 'lightweight'],
        });
      }
      if (h.provider === 'mock') {
        models.push({ id: 'nexus-mock-1', provider: 'mock', label: 'Mock (dev — no API keys)', capabilities: ['conversation'] });
      }
    }
    res.json({ models });
  });

  /** GET /api/provider-health — circuit-breaker status */
  r.get('/provider-health', (_req, res) => {
    res.json({ health: ctx.router.healthSnapshot(), usage: ctx.router.usageSnapshot() });
  });

  /** POST /api/provider-health/check — force health probes */
  r.post('/provider-health/check', async (_req, res) => {
    const health = await ctx.router.checkHealth();
    res.json({ health });
  });

  /** GET/PUT /api/settings */
  r.get('/settings', async (req, res) => {
    const settings = await ctx.repo.getSettings(req.userId);
    res.json({ settings });
  });

  r.put('/settings', async (req, res) => {
    const parsed = settingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid settings', code: 'validation', details: parsed.error.flatten() });
      return;
    }
    await ctx.repo.saveSettings(req.userId, parsed.data as UserSettings);
    res.json({ settings: parsed.data });
  });

  /** GET /api/memory — list stored memories */
  r.get('/memory', async (req, res) => {
    const kind = req.query.kind as 'conversation' | 'project' | 'preference' | 'task' | 'tool' | undefined;
    const memories = await ctx.repo.listMemories(req.userId, kind);
    res.json({ memories });
  });

  /** POST /api/memory — store a memory */
  r.post('/memory', async (req, res) => {
    const parsed = z
      .object({
        kind: z.enum(['conversation', 'project', 'preference', 'task', 'tool']),
        title: z.string().min(1).max(300),
        content: z.string().min(1).max(20_000),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid memory', code: 'validation' });
      return;
    }
    const mem = await ctx.repo.addMemory({ userId: req.userId, ...parsed.data });
    res.status(201).json({ memory: mem });
  });

  r.delete('/memory/:id', async (req, res) => {
    const ok = await ctx.repo.deleteMemory(req.userId, req.params.id!);
    res.json({ deleted: ok });
  });

  /** GET /api/usage — token usage stats */
  r.get('/usage', async (req, res) => {
    const rows = await ctx.repo.listUsage(req.userId);
    const totals = rows.reduce(
      (acc, u) => {
        acc.input += u.inputTokens;
        acc.output += u.outputTokens;
        acc.byProvider[u.provider] = acc.byProvider[u.provider] ?? { input: 0, output: 0 };
        acc.byProvider[u.provider]!.input += u.inputTokens;
        acc.byProvider[u.provider]!.output += u.outputTokens;
        return acc;
      },
      { input: 0, output: 0, byProvider: {} as Record<string, { input: number; output: number }> },
    );
    res.json({ totals, events: rows.slice(-100) });
  });

  /** GET /api/audit — audit log */
  r.get('/audit', async (req, res) => {
    const entries = await ctx.repo.listAudit(req.userId);
    res.json({ entries });
  });

  /** GET /api/tools — tool registry listing */
  r.get('/tools', (_req, res) => {
    res.json({ tools: ctx.registry.list() });
  });

  /** GET /api/settings/defaults */
  r.get('/settings/defaults', (_req, res) => {
    res.json({ settings: DEFAULT_SETTINGS as UserSettings });
  });

  /** GET /api/permissions — resolved permission set for current settings */
  r.get('/permissions', async (req, res) => {
    const settings = await ctx.repo.getSettings(req.userId);
    const perms: Permission[] = ['fs:read', 'fs:write', 'exec', 'net', 'github'];
    res.json({
      granted: perms.filter((p) => ctx.permissionsFor(settings).has(p)),
      autonomy: settings.autonomy,
    });
  });

  return r;
}
