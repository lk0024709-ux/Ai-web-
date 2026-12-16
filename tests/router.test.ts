/**
 * Router unit tests: task-based routing, fallback, health circuit breaker,
 * provider_switch surfacing, capability compatibility.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { AirRouter } from '@nexus/ai-router';
import type { ProviderAdapter, ProviderRequest } from '@nexus/provider-adapters';
import type { ProviderId, StreamChunk } from '@nexus/shared-types';

function makeAdapter(
  id: ProviderId,
  opts: { healthy?: boolean; fail?: 'stream' | 'health'; chunks?: StreamChunk[] } = {},
): ProviderAdapter {
  const { healthy = true, fail, chunks } = opts;
  return {
    id,
    configured: true,
    defaultModel: `${id}-model-1`,
    async healthCheck() {
      if (fail === 'health') return { ok: false, error: 'boom' };
      return healthy ? { ok: true, models: [`${id}-model-1`] } : { ok: false, error: 'unhealthy' };
    },
    async *stream(_req: ProviderRequest): AsyncGenerator<StreamChunk> {
      if (fail === 'stream') {
        yield { type: 'error', code: 'server_error', message: '500 internal', retryable: true };
        return;
      }
      for (const c of chunks ?? [{ type: 'delta', text: `hello from ${id}` } as StreamChunk]) {
        yield c;
      }
      yield { type: 'usage', inputTokens: 10, outputTokens: 5 };
      yield { type: 'done', finishReason: 'stop' };
    },
    async complete(req: ProviderRequest) {
      const parts: string[] = [];
      for await (const c of this.stream(req)) if (c.type === 'delta') parts.push(c.text);
      return { text: parts.join(''), inputTokens: 10, outputTokens: 5 };
    },
  };
}

async function collect(router: AirRouter, input: Parameters<AirRouter['stream']>[0]): Promise<StreamChunk[]> {
  const out: StreamChunk[] = [];
  for await (const c of router.stream(input)) out.push(c);
  return out;
}

describe('AirRouter.decide', () => {
  let router: AirRouter;
  beforeEach(() => {
    router = new AirRouter({
      adapters: { nvidia: makeAdapter('nvidia'), groq: makeAdapter('groq') },
      primary: 'nvidia',
      fallback: 'groq',
    });
  });

  it('routes reasoning → nvidia, conversation → groq', () => {
    expect(router.decide({ taskKind: 'reasoning' }).provider).toBe('nvidia');
    expect(router.decide({ taskKind: 'coding' }).provider).toBe('nvidia');
    expect(router.decide({ taskKind: 'conversation' }).provider).toBe('groq');
    expect(router.decide({ taskKind: 'summarization' }).provider).toBe('groq');
  });

  it('manual override always wins', () => {
    const d = router.decide({ taskKind: 'reasoning', provider: 'groq', model: 'custom-model' });
    expect(d.provider).toBe('groq');
    expect(d.model).toBe('custom-model');
    expect(d.reason).toBe('manual');
  });

  it('builds a compatible fallback chain', () => {
    const d = router.decide({ taskKind: 'reasoning' });
    expect(d.provider).toBe('nvidia');
    expect(d.fallbacks.some((f) => f.provider === 'groq')).toBe(true);
  });

  it('routes to fallback when preferred circuit is open', async () => {
    // open the nvidia circuit with failures
    for (let i = 0; i < 3; i++) {
      await collect(router, { messages: [], taskKind: 'reasoning' });
    }
    const spy = router as unknown as { recordFailure: (id: ProviderId, e: string) => void };
    spy.recordFailure('nvidia', 'test');
    spy.recordFailure('nvidia', 'test');
    spy.recordFailure('nvidia', 'test');
    const d = router.decide({ taskKind: 'reasoning' });
    expect(d.provider).toBe('groq');
    expect(router.healthSnapshot().find((h) => h.provider === 'nvidia')?.healthy).toBe(false);
  });
});

describe('AirRouter.stream fallback', () => {
  it('falls back on primary stream failure and emits provider_switch (never silent)', async () => {
    const router = new AirRouter({
      adapters: {
        nvidia: makeAdapter('nvidia', { fail: 'stream' }),
        groq: makeAdapter('groq'),
      },
      primary: 'nvidia',
      fallback: 'groq',
    });
    const chunks = await collect(router, { messages: [], taskKind: 'reasoning' });

    const switchEvent = chunks.find((c) => c.type === 'provider_switch');
    expect(switchEvent).toBeDefined();
    if (switchEvent?.type === 'provider_switch') {
      expect(switchEvent.from).toBe('nvidia');
      expect(switchEvent.to).toBe('groq');
      expect(switchEvent.materialChange).toBe(true); // reasoning is a material task
    }
    const text = chunks.filter((c) => c.type === 'delta').map((c) => (c.type === 'delta' ? c.text : '')).join('');
    expect(text).toContain('hello from groq');
    expect(chunks.some((c) => c.type === 'done')).toBe(true);
  });

  it('fails loudly with no healthy provider', async () => {
    const router = new AirRouter({
      adapters: {},
      primary: 'nvidia',
      fallback: 'groq',
    });
    const chunks = await collect(router, { messages: [], taskKind: 'reasoning' });
    expect(chunks.at(-1)?.type).toBe('error');
  });

  it('records usage per provider', async () => {
    const router = new AirRouter({ adapters: { groq: makeAdapter('groq') }, fallbackEnabled: false });
    await collect(router, { messages: [], taskKind: 'conversation' });
    const usage = router.usageSnapshot();
    expect(usage.input).toBe(10);
    expect(usage.output).toBe(5);
    expect(Object.keys(usage.byProvider).length).toBe(1);
  });
});
