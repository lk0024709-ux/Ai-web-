/**
 * Provider adapter tests against a local mock OpenAI-compatible SSE server.
 * Verifies streaming parse, retry, timeout, and health-check logic without
 * touching external networks.
 */
import { describe, it, expect, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { NvidiaAdapter, GroqAdapter, MockAdapter } from '@nexus/provider-adapters';

let port = 0;
let mode: 'ok' | 'fail-once' | 'always-fail' | 'slow' = 'ok';

const SSE_BODY = [
  'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n',
  'data: {"choices":[{"delta":{"content":"world"}}]}\n\n',
  'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":7}}\n\n',
  'data: [DONE]\n\n',
].join('');

let chatRequests = 0;

const server: Server = createServer((req, res) => {
  if (req.url?.endsWith('/models')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'test-model-1' }, { id: 'other-model' }] }));
    return;
  }
  if (req.url?.endsWith('/chat/completions')) {
    chatRequests++;
    if (mode === 'always-fail') {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'server exploded' }));
      return;
    }
    if (mode === 'fail-once' && chatRequests === 1) {
      // first chat attempt fails, retry succeeds
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'transient' }));
      return;
    }
    if (mode === 'slow') {
      // never respond → adapter timeout kicks in
      return;
    }
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
    });
    res.end(SSE_BODY);
    return;
  }
  res.writeHead(404).end();
});

beforeAllReady();
function beforeAllReady() {
  server.listen(0, '127.0.0.1', () => {
    port = (server.address() as { port: number }).port;
  });
}

afterAll(() => {
  server.close();
});

async function waitForPort(): Promise<number> {
  while (!port) await new Promise((r) => setTimeout(r, 20));
  return port;
}

describe('NvidiaAdapter against mock server', () => {
  it('streams SSE deltas and usage', async () => {
    const p = await waitForPort();
    mode = 'ok';
    const adapter = new NvidiaAdapter({ apiKey: 'test-key', baseUrl: `http://127.0.0.1:${p}`, model: 'test-model-1' });
    const parts: string[] = [];
    let usage: { input: number; output: number } | undefined;
    let done = false;
    for await (const c of adapter.stream({ model: 'test-model-1', messages: [] })) {
      if (c.type === 'delta') parts.push(c.text);
      if (c.type === 'usage') usage = { input: c.inputTokens, output: c.outputTokens };
      if (c.type === 'done') done = true;
    }
    expect(parts.join('')).toBe('Hello world');
    expect(usage).toEqual({ input: 12, output: 7 });
    expect(done).toBe(true);
  });

  it('healthCheck verifies configured model exists', async () => {
    const p = await waitForPort();
    const good = new NvidiaAdapter({ apiKey: 'k', baseUrl: `http://127.0.0.1:${p}`, model: 'test-model-1' });
    expect((await good.healthCheck()).ok).toBe(true);

    const bad = new NvidiaAdapter({ apiKey: 'k', baseUrl: `http://127.0.0.1:${p}`, model: 'no-such-model' });
    const res = await bad.healthCheck();
    expect(res.ok).toBe(false);
    expect(res.error).toContain('NVIDIA_MODEL');
  });

  it('retries once on 5xx then succeeds', async () => {
    const p = await waitForPort();
    mode = 'fail-once';
    chatRequests = 0;
    const adapter = new NvidiaAdapter({ apiKey: 'k', baseUrl: `http://127.0.0.1:${p}`, model: 'test-model-1', timeoutMs: 5000 });
    const parts: string[] = [];
    for await (const c of adapter.stream({ model: 'test-model-1', messages: [] })) {
      if (c.type === 'delta') parts.push(c.text);
    }
    mode = 'ok';
    expect(chatRequests).toBe(2); // 1 failed + 1 retried success
    expect(parts.join('')).toContain('Hello');
  }, 15_000);

  it('times out on a stalled endpoint', async () => {
    const p = await waitForPort();
    mode = 'slow';
    const adapter = new NvidiaAdapter({ apiKey: 'k', baseUrl: `http://127.0.0.1:${p}`, model: 'm', timeoutMs: 700 });
    await expect(
      (async () => {
        for await (const _c of adapter.stream({ model: 'm', messages: [] })) {
          /* consume */
        }
      })(),
    ).rejects.toThrow();
    mode = 'ok';
  }, 10_000);

  it('reports not_configured without an API key', async () => {
    const adapter = new NvidiaAdapter({});
    expect(adapter.configured).toBe(false);
    const chunks: string[] = [];
    for await (const c of adapter.stream({ model: 'm', messages: [] })) {
      if (c.type === 'error') chunks.push(c.code);
    }
    expect(chunks).toContain('not_configured');
  });
});

describe('GroqAdapter', () => {
  it('streams via the same OpenAI-compatible protocol', async () => {
    const p = await waitForPort();
    mode = 'ok';
    const adapter = new GroqAdapter({ apiKey: 'k', baseUrl: `http://127.0.0.1:${p}/openai/v1`, model: 'test-model-1' });
    const parts: string[] = [];
    for await (const c of adapter.stream({ model: 'test-model-1', messages: [] })) {
      if (c.type === 'delta') parts.push(c.text);
    }
    expect(parts.join('')).toBe('Hello world');
  });
});

describe('MockAdapter', () => {
  it('streams a labelled response and structured plans for json requests', async () => {
    const m = new MockAdapter();
    let text = '';
    for await (const c of m.stream({ model: 'x', messages: [{ id: '1', role: 'user', content: 'build a site', createdAt: '' }] })) {
      if (c.type === 'delta') text += c.text;
    }
    expect(text).toContain('mock provider');

    const plan = await m.complete({
      model: 'x',
      json: true,
      messages: [{ id: '1', role: 'user', content: 'Research X and write a report', createdAt: '' }],
    });
    const parsed = JSON.parse(plan.text);
    expect(Array.isArray(parsed.tasks)).toBe(true);
    expect(parsed.tasks.length).toBeGreaterThanOrEqual(3);
  });
});
