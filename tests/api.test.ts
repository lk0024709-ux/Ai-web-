/**
 * API integration tests — boots the real Express app on an ephemeral port
 * and exercises chat SSE, conversations, agent runs, settings, and security.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { Express } from 'express';
import { createContext } from '../services/api/src/context.js';
import { createApp } from '../services/api/src/app.js';

let dataDir: string;
let server: Server;
let base: string;
let app: Express;

beforeAll(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-api-'));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATA_DIR: dataDir,
    ALLOW_MOCK_PROVIDER: 'true',
    AUTH_MODE: 'off',
    RATE_LIMIT_PER_MIN: '1000',
    NVIDIA_API_KEY: '',
    GROQ_API_KEY: '',
  };
  const ctx = createContext(env);
  app = createApp(ctx, env);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  base = `http://127.0.0.1:${(addr as { port: number }).port}`;
});

afterAll(async () => {
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
  await fs.rm(dataDir, { recursive: true, force: true });
});

async function readSse(url: string, init?: RequestInit): Promise<{ events: unknown[]; text: string }> {
  const res = await fetch(url, init);
  expect(res.ok).toBe(true);
  const text = await res.text();
  const events = text
    .split('\n')
    .filter((l) => l.startsWith('data:'))
    .map((l) => JSON.parse(l.slice(5)));
  return { events, text };
}

/** Read an SSE stream until `until` matches (streams that never end, e.g. run events). */
async function readSseUntil(url: string, until: (e: unknown) => boolean, timeoutMs = 10_000): Promise<unknown[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const res = await fetch(url, { signal: controller.signal });
  expect(res.ok).toBe(true);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const events: unknown[] = [];
  try {
    while (events.length < 500) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const ev = JSON.parse(line.slice(5));
        events.push(ev);
        if (until(ev)) {
          controller.abort();
          return events;
        }
      }
    }
  } catch {
    /* aborted — expected */
  } finally {
    clearTimeout(timer);
  }
  return events;
}

describe('API integration', () => {
  it('GET /api/health', async () => {
    const res = await fetch(`${base}/api/health`);
    expect(res.ok).toBe(true);
    expect((await res.json()).ok).toBe(true);
  });

  it('GET /api/config exposes provider booleans but never keys', async () => {
    const res = await fetch(`${base}/api/config`);
    const json = (await res.json()) as Record<string, unknown>;
    const raw = JSON.stringify(json);
    expect(raw).not.toContain('api_key');
    expect(raw).not.toContain('API_KEY');
    expect((json.providers as { mock: { enabled: boolean } }).mock.enabled).toBe(true);
  });

  it('POST /api/chat streams SSE with conversation persistence', async () => {
    const { events, text } = await readSse(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'user', content: 'Hello NEXUS, what can you do?' }],
        taskKind: 'conversation',
      }),
    });

    expect(text).toContain('conversationId');
    const convEvent = events.find((e) => (e as { type: string }).type === 'conversation') as { conversationId: string };
    expect(convEvent?.conversationId).toBeTruthy();

    const deltas = events.filter((e) => (e as { type: string }).type === 'delta');
    expect(deltas.length).toBeGreaterThan(5);
    const assistantText = deltas.map((e) => (e as { text: string }).text).join('');
    expect(assistantText.length).toBeGreaterThan(20);
    expect(events.some((e) => (e as { type: string }).type === 'done')).toBe(true);
    expect(events.some((e) => (e as { type: string }).type === 'usage')).toBe(true);

    // persisted
    const convRes = await fetch(`${base}/api/conversations/${convEvent.conversationId}`);
    const convJson = (await convRes.json()) as { messages: { role: string; content: string }[] };
    expect(convJson.messages.some((m) => m.role === 'user')).toBe(true);
    expect(convJson.messages.some((m) => m.role === 'assistant' && m.content.length > 10)).toBe(true);
  }, 30_000);

  it('conversation list/export/delete', async () => {
    const list = (await (await fetch(`${base}/api/conversations`)).json()) as { conversations: { id: string; title: string }[] };
    expect(list.conversations.length).toBeGreaterThan(0);
    const id = list.conversations[0]!.id;

    const md = await fetch(`${base}/api/conversations/${id}/export?format=markdown`);
    expect(md.ok).toBe(true);
    expect(md.headers.get('content-type')).toContain('markdown');
    expect(await md.text()).toContain('#');

    const del = await fetch(`${base}/api/conversations/${id}`, { method: 'DELETE' });
    expect((await del.json()).deleted).toBe(true);
  });

  it('rejects invalid chat payloads', async () => {
    const res = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [] }),
    });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('validation');
  });

  it('agent run lifecycle: create → plan → execute → complete (SSE events)', async () => {
    const createRes = await fetch(`${base}/api/agent/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ objective: 'Generate a comprehensive markdown report about autonomous agent design patterns' }),
    });
    expect(createRes.status).toBe(201);
    const { run } = (await createRes.json()) as { run: { id: string; status: string } };
    expect(run.id).toBeTruthy();

    // wait for completion by polling snapshot
    let finalStatus = '';
    for (let i = 0; i < 200; i++) {
      const res = await fetch(`${base}/api/agent/runs/${run.id}`);
      const json = (await res.json()) as { run: { status: string } };
      finalStatus = json.run.status;
      if (['completed', 'failed', 'cancelled'].includes(finalStatus)) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    expect(finalStatus).toBe('completed');

    // event stream replays from cursor
    const detail = (await (await fetch(`${base}/api/agent/runs/${run.id}`)).json()) as {
      run: { events: { seq: number; kind: string }[]; logs: unknown[]; plan: { tasks: unknown[] } };
    };
    expect(detail.run.events.some((e) => e.kind === 'plan')).toBe(true);
    expect(detail.run.events.some((e) => e.kind === 'tool')).toBe(true);
    expect(detail.run.logs.length).toBeGreaterThan(0);
    expect(detail.run.plan.tasks.length).toBeGreaterThan(2);

    const sseEvents = await readSseUntil(
      `${base}/api/agent/runs/${run.id}/events?since=0`,
      (e) => (e as { kind: string }).kind === 'snapshot',
    );
    expect(sseEvents.some((e) => (e as { kind: string }).kind === 'snapshot')).toBe(true);

    // workspace files endpoint
    const files = (await (await fetch(`${base}/api/agent/runs/${run.id}/files`)).json()) as { files: { path: string }[] };
    expect(files.files.length).toBeGreaterThan(0);

    // path traversal blocked
    const escape = await fetch(`${base}/api/agent/runs/${run.id}/file?path=../../../etc/passwd`);
    expect(escape.status).toBe(400);
  }, 60_000);

  it('settings round-trip + usage stats', async () => {
    const put = await fetch(`${base}/api/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        primaryProvider: 'nvidia',
        fallbackProvider: 'groq',
        autonomy: 'semi',
        toolPermissions: { 'fs:read': true, 'fs:write': true, exec: false, net: true, github: false },
        theme: 'dark',
        language: 'en',
        memoryEnabled: true,
      }),
    });
    expect(put.ok).toBe(true);
    const get = (await (await fetch(`${base}/api/settings`)).json()) as { settings: { primaryProvider: string } };
    expect(get.settings.primaryProvider).toBe('nvidia');

    const usage = (await (await fetch(`${base}/api/usage`)).json()) as { totals: { input: number; output: number } };
    expect(usage.totals.input).toBeGreaterThanOrEqual(0);
  });

  it('memory CRUD', async () => {
    const post = await fetch(`${base}/api/memory`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'preference', title: 'Prefers dark mode', content: 'User always picks dark theme' }),
    });
    expect(post.status).toBe(201);
    const { memory } = (await post.json()) as { memory: { id: string } };
    const list = (await (await fetch(`${base}/api/memory`)).json()) as { memories: { id: string }[] };
    expect(list.memories.some((m) => m.id === memory.id)).toBe(true);
    const del = await fetch(`${base}/api/memory/${memory.id}`, { method: 'DELETE' });
    expect((await del.json()).deleted).toBe(true);
  });

  it('404 for unknown API routes', async () => {
    const res = await fetch(`${base}/api/nope`);
    expect(res.status).toBe(404);
  });
});
