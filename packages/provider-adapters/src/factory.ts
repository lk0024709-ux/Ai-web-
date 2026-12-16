/**
 * Adapter factory — builds the configured provider set from environment.
 */
import type { ProviderId } from '@nexus/shared-types';
import type { ProviderAdapter } from './base.js';
import { NvidiaAdapter } from './nvidia.js';
import { GroqAdapter } from './groq.js';
import { MockAdapter } from './mock.js';

export interface ProviderEnv {
  NVIDIA_API_KEY?: string;
  NVIDIA_BASE_URL?: string;
  NVIDIA_MODEL?: string;
  GROQ_API_KEY?: string;
  GROQ_BASE_URL?: string;
  GROQ_MODEL?: string;
  ALLOW_MOCK_PROVIDER?: string;
  REQUEST_TIMEOUT_MS?: string;
}

export interface AdapterSet {
  adapters: Partial<Record<ProviderId, ProviderAdapter>>;
  /** Which providers are actually usable right now. */
  configured: ProviderId[];
}

export function buildAdapters(env: ProviderEnv = process.env): AdapterSet {
  const timeoutMs = Number(env.REQUEST_TIMEOUT_MS ?? 60_000);
  const adapters: Partial<Record<ProviderId, ProviderAdapter>> = {};

  const nvidia = new NvidiaAdapter({
    apiKey: env.NVIDIA_API_KEY,
    baseUrl: env.NVIDIA_BASE_URL,
    model: env.NVIDIA_MODEL,
    timeoutMs,
  });
  if (nvidia.configured) adapters.nvidia = nvidia;

  const groq = new GroqAdapter({
    apiKey: env.GROQ_API_KEY,
    baseUrl: env.GROQ_BASE_URL,
    model: env.GROQ_MODEL,
    timeoutMs,
  });
  if (groq.configured) adapters.groq = groq;

  const allowMock = env.ALLOW_MOCK_PROVIDER !== 'false';
  const hasReal = Boolean(adapters.nvidia || adapters.groq);
  if (allowMock && !hasReal) {
    adapters.mock = new MockAdapter();
  }

  return { adapters, configured: Object.keys(adapters) as ProviderId[] };
}
