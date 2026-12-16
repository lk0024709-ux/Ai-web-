/**
 * NVIDIA API adapter (OpenAI-compatible chat completions).
 *
 * Endpoint/model id are configuration, not assumptions: base URL from
 * NVIDIA_BASE_URL (default https://integrate.api.nvidia.com/v1), model id
 * from NVIDIA_MODEL. Verify supported ids with GET {base}/models — run
 * `npm run verify:providers` (see docs/SETUP.md).
 */
import type { StreamChunk, ProviderId } from '@nexus/shared-types';
import type { ProviderAdapter, ProviderRequest } from './base.js';
import { parseOpenAiSse, ProviderHttpError, withRetries } from './base.js';

export interface NvidiaOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
}

export class NvidiaAdapter implements ProviderAdapter {
  readonly id: ProviderId = 'nvidia';
  readonly configured: boolean;
  private baseUrl: string;
  private model: string;
  private timeoutMs: number;

  constructor(private opts: NvidiaOptions = {}) {
    this.configured = Boolean(opts.apiKey);
    this.baseUrl = (opts.baseUrl ?? 'https://integrate.api.nvidia.com/v1').replace(/\/$/, '');
    this.model = opts.model ?? '';
    this.timeoutMs = opts.timeoutMs ?? 60_000;
  }

  get defaultModel(): string {
    return this.model;
  }

  private headers(): Record<string, string> {
    return {
      'content-type': 'application/json',
      ...(this.opts.apiKey ? { authorization: `Bearer ${this.opts.apiKey}` } : {}),
    };
  }

  async healthCheck(): Promise<{ ok: boolean; error?: string; models?: string[] }> {
    if (!this.configured) return { ok: false, error: 'NVIDIA_API_KEY not configured' };
    try {
      const res = await fetch(`${this.baseUrl}/models`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        return { ok: false, error: `GET /models → ${res.status}: ${body.slice(0, 200)}` };
      }
      const json = (await res.json()) as { data?: { id: string }[] };
      const models = (json.data ?? []).map((m) => m.id);
      if (this.model && models.length > 0 && !models.includes(this.model)) {
        return {
          ok: false,
          error: `Configured NVIDIA_MODEL "${this.model}" not found in /models. Update NVIDIA_MODEL.`,
          models,
        };
      }
      return { ok: true, models };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  private toWire(req: ProviderRequest): Record<string, unknown> {
    return {
      model: req.model || this.model,
      messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
      temperature: req.temperature ?? 0.7,
      max_tokens: req.maxTokens ?? 4096,
      stream: true,
      ...(req.json ? { response_format: { type: 'json_object' } } : {}),
    };
  }

  async *stream(req: ProviderRequest): AsyncGenerator<StreamChunk> {
    if (!this.configured) {
      yield { type: 'error', code: 'not_configured', message: 'NVIDIA API key not configured', retryable: false };
      return;
    }
    if (!req.model && !this.model) {
      yield {
        type: 'error',
        code: 'no_model',
        message: 'NVIDIA_MODEL is not set — verify the supported model id via GET /models',
        retryable: false,
      };
      return;
    }

    const res = await withRetries(
      async () => {
        const r = await fetch(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify(this.toWire(req)),
          signal: req.signal ?? AbortSignal.timeout(this.timeoutMs),
        });
        if (!r.ok || !r.body) {
          const body = await r.text().catch(() => '');
          throw new ProviderHttpError(r.status, `NVIDIA ${r.status}: ${body.slice(0, 300)}`, body);
        }
        return r;
      },
      { retries: 1, timeoutMs: this.timeoutMs, signal: req.signal },
    );

    let inputTokens = 0;
    let outputTokens = 0;
    let finishReason = 'stop';

    for await (const part of parseOpenAiSse(res.body!)) {
      if (part.inputTokens) inputTokens = part.inputTokens;
      if (part.outputTokens) outputTokens = part.outputTokens;
      if (part.finishReason) finishReason = part.finishReason;
      if (part.delta) yield { type: 'delta', text: part.delta };
    }
    if (inputTokens || outputTokens) {
      yield { type: 'usage', inputTokens, outputTokens };
    }
    yield { type: 'done', finishReason };
  }

  async complete(req: ProviderRequest): Promise<{ text: string; inputTokens: number; outputTokens: number }> {
    const parts: string[] = [];
    let inputTokens = 0;
    let outputTokens = 0;
    for await (const chunk of this.stream({ ...req, signal: req.signal })) {
      if (chunk.type === 'delta') parts.push(chunk.text);
      if (chunk.type === 'usage') {
        inputTokens = chunk.inputTokens;
        outputTokens = chunk.outputTokens;
      }
      if (chunk.type === 'error') throw new Error(`${chunk.code}: ${chunk.message}`);
    }
    return { text: parts.join(''), inputTokens, outputTokens };
  }
}
