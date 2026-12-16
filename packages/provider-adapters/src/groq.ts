/**
 * Groq Cloud adapter (OpenAI-compatible, https://api.groq.com/openai/v1).
 * Model ids are configurable via GROQ_MODEL; verify with GET /openai/v1/models.
 */
import type { StreamChunk, ProviderId } from '@nexus/shared-types';
import type { ProviderAdapter, ProviderRequest } from './base.js';
import { parseOpenAiSse, ProviderHttpError, withRetries } from './base.js';

export interface GroqOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
}

export class GroqAdapter implements ProviderAdapter {
  readonly id: ProviderId = 'groq';
  readonly configured: boolean;
  private baseUrl: string;
  private model: string;
  private timeoutMs: number;

  constructor(private opts: GroqOptions = {}) {
    this.configured = Boolean(opts.apiKey);
    this.baseUrl = (opts.baseUrl ?? 'https://api.groq.com/openai/v1').replace(/\/$/, '');
    this.model = opts.model ?? 'llama-3.3-70b-versatile';
    this.timeoutMs = opts.timeoutMs ?? 30_000;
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
    if (!this.configured) return { ok: false, error: 'GROQ_API_KEY not configured' };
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
          error: `Configured GROQ_MODEL "${this.model}" not found in /models. Update GROQ_MODEL.`,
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
      yield { type: 'error', code: 'not_configured', message: 'GROQ API key not configured', retryable: false };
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
          throw new ProviderHttpError(r.status, `Groq ${r.status}: ${body.slice(0, 300)}`, body);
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
