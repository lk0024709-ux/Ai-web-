# NEXUS AI — API Reference

Base URL: `/api` (dev: `http://localhost:8787`, via web proxy at `:5173/api`).

All request/response bodies are JSON unless noted. Errors:
`{ "error": string, "code": string, "details"?: unknown }`.

## Meta

| Method | Path | Description |
|---|---|---|
| GET | `/health` | liveness |
| GET | `/config` | public config: provider booleans + health (never keys) |
| GET | `/models` | available models from healthy providers |
| GET | `/provider-health` | circuit-breaker status + usage snapshot |
| POST | `/provider-health/check` | force health probes |
| GET | `/tools` | tool registry listing |
| GET | `/permissions` | resolved permission set for current settings |

## Chat (SSE)

### `POST /chat`

Body:

```json
{
  "conversationId": "uuid?", 
  "messages": [{ "role": "user", "content": "…" }],
  "provider": "nvidia|groq|mock?",
  "model": "…?",
  "taskKind": "reasoning|coding|research|conversation|summarization|lightweight?"
}
```

Response `text/event-stream`, `data:` lines:

```json
{ "type": "conversation", "conversationId": "…" }
{ "type": "delta", "text": "…" }
{ "type": "provider_switch", "from": "nvidia", "to": "groq", "reason": "…", "materialChange": true }
{ "type": "usage", "inputTokens": 12, "outputTokens": 34 }
{ "type": "done", "finishReason": "stop" }
{ "type": "error", "code": "…", "message": "…", "retryable": false }
```

## Conversations

| Method | Path | Description |
|---|---|---|
| GET | `/conversations` | list (newest first) |
| GET | `/conversations/:id` | conversation + messages |
| PATCH | `/conversations/:id` | rename `{ "title": "…" }` |
| DELETE | `/conversations/:id` | delete |
| GET | `/conversations/:id/export?format=json\|markdown` | downloadable export |

## Agent runs

### `POST /agent/runs`

Body: `{ "objective": "…", "provider"?: …, "model"?: …, "autonomy"?: "supervised|semi|full" }`
→ `201 { "run": AgentRun }` — execution starts immediately.

### `GET /agent/runs` · `GET /agent/runs/:id`

List (light events/logs) / full snapshot — the snapshot is the recovery
source of truth after a browser refresh.

### `GET /agent/runs/:id/events?since=<seq>` (SSE)

Replays persisted events after `since`, then streams live updates:

```json
{ "kind": "event", "event": { "kind": "task_start", "taskId": "…", "seq": 7, "at": "…" } }
{ "kind": "snapshot", "run": { … } }
```

### `POST /agent/runs/:id/control`

Body: `{ "action": "start|pause|resume|stop|retry|approve|reject" }`

Each action maps to a real engine signal; state transitions are persisted
before any UI hears about them.

### Workspace files

| Method | Path | Description |
|---|---|---|
| GET | `/agent/runs/:id/files` | recursive listing |
| GET | `/agent/runs/:id/file?path=…` | read file (path-jail enforced, 400 on escape) |
| GET | `/agent/runs/:id/preview/*` | static preview (sites) |
| GET | `/agent/runs/:id/download` | ZIP of workspace |

## Settings / memory / usage

| Method | Path | Description |
|---|---|---|
| GET/PUT | `/settings` | user settings (providers, autonomy, tools, theme) |
| GET | `/settings/defaults` | defaults |
| GET/POST | `/memory` | list / store `{ kind, title, content }` |
| DELETE | `/memory/:id` | delete memory |
| GET | `/usage` | token totals per provider + recent events |
| GET | `/audit` | audit log (run actions, provider switches) |

## Rate limiting

Token bucket per user (`RATE_LIMIT_PER_MIN`, burst ×2). Exceeded →
`429 { code: "rate_limited" }`.
