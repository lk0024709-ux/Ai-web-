/**
 * Unified AI router.
 *
 * Responsibilities:
 *  - manual model/provider overrides always win
 *  - task-based provider selection (reasoning → NVIDIA, fast → Groq)
 *  - health-based circuit breaker per provider
 *  - capability-aware fallback: never silently switch when the switch would
 *    materially change task capabilities — surface provider_switch instead,
 *    or fail loudly when no compatible fallback exists
 *  - token usage accounting
 */
import type {
  ProviderId,
  RouteDecision,
  StreamChunk,
  TaskKind,
  UnifiedMessage,
  ProviderHealth,
} from '@nexus/shared-types';
import type { ProviderAdapter, ProviderRequest } from '@nexus/provider-adapters';

export interface RouterOptions {
  adapters: Partial<Record<ProviderId, ProviderAdapter>>;
  primary?: ProviderId;
  fallback?: ProviderId;
  fallbackEnabled?: boolean;
  /** Consecutive failures before the circuit opens. */
  failureThreshold?: number;
  /** Cooldown before a half-open probe. */
  cooldownMs?: number;
  onUsage?: (usage: {
    provider: ProviderId;
    model: string;
    inputTokens: number;
    outputTokens: number;
  }) => void;
}

/**
 * Task-kind → preferred provider route table (spec §5).
 * Capability classes let us reason about fallback compatibility.
 */
const ROUTE_TABLE: Record<TaskKind, { provider: ProviderId; compatible: ProviderId[] }> = {
  reasoning: { provider: 'nvidia', compatible: ['nvidia', 'groq'] },
  coding: { provider: 'nvidia', compatible: ['nvidia', 'groq'] },
  research: { provider: 'nvidia', compatible: ['nvidia', 'groq'] },
  conversation: { provider: 'groq', compatible: ['groq', 'nvidia'] },
  summarization: { provider: 'groq', compatible: ['groq', 'nvidia'] },
  lightweight: { provider: 'groq', compatible: ['groq', 'nvidia'] },
};

/** Task kinds where switching to a non-preferred provider is a material change. */
const MATERIAL_TASKS = new Set<TaskKind>(['reasoning', 'coding', 'research']);

export interface StreamChatInput {
  messages: UnifiedMessage[];
  taskKind?: TaskKind;
  /** Manual overrides — highest precedence. */
  provider?: ProviderId;
  model?: string;
  temperature?: number;
  maxTokens?: number;
  json?: boolean;
  signal?: AbortSignal;
}

export class AirRouter {
  private health = new Map<ProviderId, { failures: number; downUntil: number; lastError?: string; lastCheckedAt: string }>();
  private usage = { input: 0, output: 0, byProvider: {} as Record<string, { input: number; outputTokens: number }> };

  constructor(private opts: RouterOptions) {
    for (const id of Object.keys(opts.adapters) as ProviderId[]) {
      this.health.set(id, { failures: 0, downUntil: 0, lastCheckedAt: new Date().toISOString() });
    }
  }

  private get failureThreshold() {
    return this.opts.failureThreshold ?? 3;
  }
  private get cooldownMs() {
    return this.opts.cooldownMs ?? 30_000;
  }

  isHealthy(id: ProviderId): boolean {
    const h = this.health.get(id);
    if (!h) return false;
    if (h.downUntil > Date.now()) return false;
    return (this.opts.adapters[id]?.configured ?? false) && h.failures < this.failureThreshold;
  }

  healthSnapshot(): ProviderHealth[] {
    return (Object.keys(this.opts.adapters) as ProviderId[]).map((id) => {
      const h = this.health.get(id);
      return {
        provider: id,
        healthy: this.isHealthy(id),
        lastCheckedAt: h?.lastCheckedAt ?? new Date().toISOString(),
        consecutiveFailures: h?.failures ?? 0,
        lastError: h?.lastError,
      };
    });
  }

  private recordFailure(id: ProviderId, error: string) {
    const h = this.health.get(id) ?? { failures: 0, downUntil: 0, lastCheckedAt: '' };
    h.failures += 1;
    h.lastError = error;
    h.lastCheckedAt = new Date().toISOString();
    if (h.failures >= this.failureThreshold) {
      h.downUntil = Date.now() + this.cooldownMs;
    }
    this.health.set(id, h);
  }

  private recordSuccess(id: ProviderId) {
    this.health.set(id, { failures: 0, downUntil: 0, lastCheckedAt: new Date().toISOString() });
  }

  /** Run health probes concurrently and update circuits. */
  async checkHealth(): Promise<ProviderHealth[]> {
    await Promise.all(
      (Object.entries(this.opts.adapters) as [ProviderId, ProviderAdapter][]).map(async ([id, adapter]) => {
        try {
          const res = await adapter.healthCheck();
          if (res.ok) this.recordSuccess(id);
          else this.recordFailure(id, res.error ?? 'health check failed');
        } catch (err) {
          this.recordFailure(id, (err as Error).message);
        }
      }),
    );
    return this.healthSnapshot();
  }

  /**
   * Decide the provider/model for a request. Pure decision — no network.
   */
  decide(input: { taskKind?: TaskKind; provider?: ProviderId; model?: string }): RouteDecision {
    const taskKind = input.taskKind ?? 'conversation';
    const route = ROUTE_TABLE[taskKind];
    const available = (Object.keys(this.opts.adapters) as ProviderId[]).filter((id) => this.isHealthy(id));

    const fallbacks: RouteDecision['fallbacks'] = [];

    // 1. Manual override
    if (input.provider) {
      const adapter = this.opts.adapters[input.provider];
      if (adapter?.configured && this.isHealthy(input.provider)) {
        const model = input.model || (adapter as { defaultModel?: string }).defaultModel || '';
        const fb: RouteDecision['fallbacks'] = [];
        if (this.opts.fallbackEnabled !== false && input.provider !== this.opts.fallback && this.opts.fallback) {
          const fbAdapter = this.opts.adapters[this.opts.fallback];
          if (fbAdapter?.configured && this.isHealthy(this.opts.fallback)) {
            fb.push({
              provider: this.opts.fallback,
              model: (fbAdapter as { defaultModel?: string }).defaultModel ?? '',
              reason: 'configured fallback provider',
            });
          }
        }
        return { provider: input.provider, model, reason: 'manual', fallbacks: fb };
      }
      // Manual pick unavailable → fall through to auto with a note in fallbacks.
      fallbacks.push({
        provider: input.provider,
        model: input.model ?? '',
        reason: 'requested provider unavailable — auto-routed instead',
      });
    }

    // 2. Task-kind route table, restricted to healthy adapters
    const preferred = route.provider;
    const ordered: ProviderId[] = [
      preferred,
      ...(this.opts.fallback && this.opts.fallback !== preferred ? [this.opts.fallback] : []),
      ...route.compatible,
      // dev mock (labelled in the UI) is always the last resort
      ...available.filter((id) => id === 'mock'),
    ].filter((v, i, a) => a.indexOf(v) === i);

    const chosen = ordered.find((id) => available.includes(id) && this.opts.adapters[id]);
    if (!chosen) {
      // Nothing healthy — return preferred anyway; stream() will surface the error.
      const adapter = this.opts.adapters[preferred];
      return {
        provider: preferred,
        model: input.model || (adapter as { defaultModel?: string })?.defaultModel || '',
        reason: 'default',
        fallbacks,
      };
    }

    // Build capability-aware fallback chain
    if (this.opts.fallbackEnabled !== false) {
      for (const id of ordered) {
        if (id === chosen) continue;
        if (!available.includes(id)) continue;
        const compatible = route.compatible.includes(id) || id === 'mock';
        if (!compatible) continue; // incompatible → do not add to chain (fail loudly instead)
        fallbacks.push({
          provider: id,
          model: (this.opts.adapters[id] as { defaultModel?: string })?.defaultModel ?? '',
          reason:
            id === 'mock'
              ? 'development mock provider (clearly labelled — no API keys configured)'
              : id === preferred
                ? 'preferred provider for this task kind'
                : `compatible fallback for "${taskKind}"`,
        });
      }
    }

    const adapter = this.opts.adapters[chosen];
    return {
      provider: chosen,
      model: input.model || (adapter as { defaultModel?: string })?.defaultModel || '',
      reason: input.provider ? 'fallback' : 'task-kind',
      fallbacks,
    };
  }

  /**
   * Stream a chat completion with automatic fallback.
   * Yields provider_switch events (never silent) when switching occurs.
   */
  async *stream(input: StreamChatInput): AsyncGenerator<StreamChunk> {
    const decision = this.decide(input);
    const chain = [
      { provider: decision.provider, model: decision.model },
      ...decision.fallbacks.map((f) => ({ provider: f.provider, model: f.model })),
    ];

    let lastError: StreamChunk & { type: 'error' } | undefined;
    const tried = new Set<ProviderId>();

    for (let i = 0; i < chain.length; i++) {
      const step = chain[i];
      if (tried.has(step.provider)) continue;
      tried.add(step.provider);

      const adapter = this.opts.adapters[step.provider];
      if (!adapter?.configured) {
        lastError = {
          type: 'error',
          code: 'not_configured',
          message: `Provider ${step.provider} is not configured`,
          retryable: i < chain.length - 1,
        };
        continue;
      }

      const req: ProviderRequest = {
        model: step.model,
        messages: input.messages,
        temperature: input.temperature,
        maxTokens: input.maxTokens,
        json: input.json,
        signal: input.signal,
      };

      if (i > 0) {
        const from = chain[i - 1].provider;
        const materialChange = MATERIAL_TASKS.has(input.taskKind ?? 'conversation') && step.provider !== 'nvidia';
        yield {
          type: 'provider_switch',
          from,
          to: step.provider,
          reason: `primary failed (${lastError?.message ?? 'unknown error'})`,
          materialChange,
        };
      }

      let sawError = false;
      let usageSent = false;
      try {
        for await (const chunk of adapter.stream(req)) {
          if (chunk.type === 'error') {
            lastError = chunk;
            sawError = true;
            if (chunk.retryable && i < chain.length - 1) break; // try fallback
            if (i < chain.length - 1 && chunk.code !== 'not_configured') {
              // provider-level failure: allow fallback attempt
              break;
            }
            yield chunk;
            if (i === chain.length - 1) return;
            break;
          }
          if (chunk.type === 'usage') {
            usageSent = true;
            this.recordUsage(step.provider, step.model, chunk.inputTokens, chunk.outputTokens);
          }
          yield chunk;
        }
        if (!sawError) {
          this.recordSuccess(step.provider);
          return; // completed on this provider
        }
        this.recordFailure(step.provider, lastError?.message ?? 'stream error');
      } catch (err) {
        const message = (err as Error).message;
        lastError = { type: 'error', code: 'provider_failure', message, retryable: i < chain.length - 1 };
        this.recordFailure(step.provider, message);
        if (i === chain.length - 1) {
          yield lastError;
          return;
        }
        // continue to fallback
      } finally {
        if (!usageSent) {
          /* usage may arrive only at the end; already recorded when present */
        }
      }
    }

    // Exhausted the chain
    yield lastError ?? { type: 'error', code: 'no_provider', message: 'No healthy provider available', retryable: false };
  }

  private recordUsage(provider: ProviderId, model: string, input: number, output: number) {
    this.usage.input += input;
    this.usage.output += output;
    const key = `${provider}:${model}`;
    const cur = this.usage.byProvider[key] ?? { input: 0, outputTokens: 0 };
    cur.input += input;
    cur.outputTokens += output;
    this.usage.byProvider[key] = cur;
    this.opts.onUsage?.({ provider, model, inputTokens: input, outputTokens: output });
  }

  usageSnapshot() {
    return structuredClone(this.usage);
  }

  /** Non-streaming complete via the router (planner/verifier use this). */
  async complete(input: StreamChatInput): Promise<{ text: string; inputTokens: number; outputTokens: number }> {
    const parts: string[] = [];
    let inputTokens = 0;
    let outputTokens = 0;
    for await (const chunk of this.stream(input)) {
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
