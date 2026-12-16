/** API client — REST helpers + SSE streaming over fetch. */
import type {
  AgentRun,
  ChatRequestPayload,
  Conversation,
  ModelInfo,
  ProviderStatusResponse,
  RunControlAction,
  StreamChunk,
  UnifiedMessage,
  UserSettings,
} from '@nexus/shared-types';

const BASE = '/api';

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? `Request failed (${res.status})`);
  return json;
}

export const api = {
  config: () => req<{ providers: ProviderStatusResponse; authMode: string }>('/config'),
  models: () => req<{ models: ModelInfo[] }>('/models'),
  providerHealth: () => req<{ health: unknown[]; usage: unknown }>('/provider-health'),

  conversations: () => req<{ conversations: Conversation[] }>('/conversations'),
  conversation: (id: string) =>
    req<{ conversation: Conversation; messages: UnifiedMessage[] }>(`/conversations/${id}`),
  renameConversation: (id: string, title: string) =>
    req<{ conversation: Conversation }>(`/conversations/${id}`, { method: 'PATCH', body: JSON.stringify({ title }) }),
  deleteConversation: (id: string) => req<{ deleted: boolean }>(`/conversations/${id}`, { method: 'DELETE' }),
  exportUrl: (id: string, format: 'json' | 'markdown') => `${BASE}/conversations/${id}/export?format=${format}`,

  settings: () => req<{ settings: UserSettings }>('/settings'),
  saveSettings: (settings: UserSettings) =>
    req<{ settings: UserSettings }>('/settings', { method: 'PUT', body: JSON.stringify(settings) }),

  runs: () => req<{ runs: AgentRun[] }>('/agent/runs'),
  run: (id: string) => req<{ run: AgentRun }>(`/agent/runs/${id}`),
  createRun: (objective: string, autonomy?: string) =>
    req<{ run: AgentRun }>('/agent/runs', {
      method: 'POST',
      body: JSON.stringify({ objective, autonomy }),
    }),
  controlRun: (id: string, action: RunControlAction) =>
    req<{ run: AgentRun }>(`/agent/runs/${id}/control`, { method: 'POST', body: JSON.stringify({ action }) }),
  runFiles: (id: string) => req<{ files: { path: string; type: string; size?: number }[] }>(`/agent/runs/${id}/files`),
  runFile: (id: string, path: string) =>
    req<{ path: string; type: string; content: string | null; size: number }>(
      `/agent/runs/${id}/file?path=${encodeURIComponent(path)}`,
    ),
  runDownloadUrl: (id: string) => `${BASE}/agent/runs/${id}/download`,
  runPreviewUrl: (id: string, path: string) => `${BASE}/agent/runs/${id}/preview/${path}`,

  usage: () => req<{ totals: { input: number; output: number; byProvider: Record<string, { input: number; output: number }> } }>('/usage'),
  memories: () => req<{ memories: { id: string; kind: string; title: string; content: string; createdAt: string }[] }>('/memory'),
  deleteMemory: (id: string) => req<{ deleted: boolean }>(`/memory/${id}`, { method: 'DELETE' }),
  tools: () => req<{ tools: { name: string; description: string; dangerous: boolean }[] }>('/tools'),
};

/**
 * Stream a chat completion. Calls onEvent for every StreamChunk plus a
 * synthetic {type:'conversation'} event carrying the id when created.
 */
export async function streamChat(
  payload: ChatRequestPayload,
  handlers: {
    onEvent: (e: StreamChunk | { type: 'conversation'; conversationId: string }) => void;
    signal?: AbortSignal;
  },
): Promise<void> {
  const res = await fetch(`${BASE}/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: handlers.signal,
  });
  if (!res.ok || !res.body) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { error?: string }).error ?? `Chat failed (${res.status})`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      try {
        handlers.onEvent(JSON.parse(line.slice(5)));
      } catch {
        /* ignore malformed */
      }
    }
  }
}

/** Subscribe to agent run events (SSE) with automatic reconnect. */
export function subscribeRun(
  runId: string,
  handlers: {
    onEvent: (ev: unknown) => void;
    onSnapshot: (run: AgentRun) => void;
    onError?: (err: Event) => void;
  },
): () => void {
  let closed = false;
  let es: EventSource | null = null;
  let retry = 0;

  function connect() {
    if (closed) return;
    es = new EventSource(`${BASE}/agent/runs/${runId}/events?since=${lastSeq}`);
    es.onmessage = (msg) => {
      try {
        const data = JSON.parse(msg.data) as { kind: string; event?: unknown; run?: AgentRun };
        if (data.kind === 'snapshot' && data.run) {
          lastSeq = data.run.checkpointSeq;
          handlers.onSnapshot(data.run);
        } else if (data.kind === 'event' && data.event) {
          const ev = data.event as { seq?: number };
          if (ev.seq) lastSeq = Math.max(lastSeq, ev.seq);
          handlers.onEvent(data.event);
        }
      } catch {
        /* ignore */
      }
    };
    es.onerror = (err) => {
      if (closed) return;
      handlers.onError?.(err);
      es?.close();
      retry += 1;
      if (retry <= 20) setTimeout(connect, Math.min(1000 * retry, 8000));
    };
    es.onopen = () => {
      retry = 0;
    };
  }

  let lastSeq = 0;
  connect();
  return () => {
    closed = true;
    es?.close();
  };
}
