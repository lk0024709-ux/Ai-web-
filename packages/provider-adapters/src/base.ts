/**
 * Provider adapter contract + shared streaming helpers.
 *
 * Every adapter converts the unified message format to its provider wire
 * format and yields StreamChunk events through one async-iterable interface.
 */
import type { StreamChunk, UnifiedMessage, ProviderId } from '@nexus/shared-types';

export interface ProviderRequest {
  model: string;
  messages: UnifiedMessage[];
  temperature?: number;
  maxTokens?: number;
  /** Force JSON output where the provider supports it (planning). */
  json?: boolean;
  signal?: AbortSignal;
}

export interface ProviderAdapter {
  readonly id: ProviderId;
  /** True when an API key / endpoint is configured. */
  readonly configured: boolean;
  /** Default model id for this adapter (when configured). */
  readonly defaultModel?: string;
  /** Verify connectivity against the provider's /models endpoint. */
  healthCheck(): Promise<{ ok: boolean; error?: string; models?: string[] }>;
  /** Unified streaming interface. */
  stream(req: ProviderRequest): AsyncGenerator<StreamChunk>;
  /** Non-streaming convenience used by planners/verifiers. */
  complete(req: ProviderRequest): Promise<{ text: string; inputTokens: number; outputTokens: number }>;
}

/** Per-request timeout + single retry for retryable failures. */
export async function withRetries<T>(
  fn: (attempt: number) => Promise<T>,
  opts: { retries?: number; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<T> {
  const retries = opts.retries ?? 1;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await withTimeout(fn(attempt), opts.timeoutMs ?? 60_000, opts.signal);
    } catch (err) {
      lastErr = err;
      if (!isRetryable(err) || attempt === retries) throw err;
      await sleep(500 * (attempt + 1));
    }
  }
  throw lastErr;
}

export function withTimeout<T>(p: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const e = new Error(`Provider request timed out after ${ms}ms`) as Error & { code?: string };
      e.code = 'ETIMEDOUT';
      reject(e);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      const e = new Error('aborted') as Error & { code?: string };
      e.code = 'ABORTED';
      reject(e);
    };
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }
    p.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

export function isRetryable(err: unknown): boolean {
  const e = err as { code?: string; status?: number; message?: string };
  if (e?.code === 'ETIMEDOUT' || e?.code === 'ECONNRESET' || e?.code === 'ECONNREFUSED') return true;
  if (e?.code === 'ABORTED') return false;
  if (typeof e?.status === 'number') return e.status === 429 || e.status >= 500;
  return false;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Parse an OpenAI-style SSE byte stream into JSON deltas.
 * Works for both NVIDIA (integrate.api.nvidia.com) and Groq (/openai/v1).
 */
export async function* parseOpenAiSse(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<{ delta?: string; finishReason?: string; inputTokens?: number; outputTokens?: number }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const raw of lines) {
        const line = raw.trim();
        if (!line || line.startsWith(':')) continue; // heartbeat / comment
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') return;
        try {
          const json = JSON.parse(payload);
          const choice = json.choices?.[0];
          const delta = choice?.delta?.content ?? choice?.text ?? '';
          yield {
            delta: typeof delta === 'string' && delta.length > 0 ? delta : undefined,
            finishReason: choice?.finish_reason ?? undefined,
            inputTokens: json.usage?.prompt_tokens,
            outputTokens: json.usage?.completion_tokens,
          };
        } catch {
          // ignore malformed keep-alive lines
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export class ProviderHttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public body?: string,
  ) {
    super(message);
    this.name = 'ProviderHttpError';
  }
}

export function providerErrorStatus(err: unknown): number | undefined {
  return (err as ProviderHttpError)?.status;
}
