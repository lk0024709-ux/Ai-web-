# NEXUS AI — System Architecture

## 1. Overview

NEXUS AI is a monorepo containing a React chat/agent frontend, a TypeScript API
service (SSE streaming, conversation + agent persistence, tool execution), an
optional standalone agent worker for long-running jobs, and four shared
packages: `shared-types`, `provider-adapters`, `ai-router`, `tool-registry`.

```
nexus-ai/
├── .github/workflows/          CI, deploy, security
├── apps/web/                   React + Vite + Tailwind + shadcn-style UI
├── services/api/               Express API: chat SSE, agent runs, files, memory
├── services/agent-worker/      Standalone worker for long-running agent jobs
├── packages/
│   ├── shared-types/           Unified message/run/tool types (single source of truth)
│   ├── provider-adapters/      NVIDIA Nemotron + Groq + mock adapters, SSE parsing
│   ├── ai-router/              Task-based routing, fallback, health, usage tracking
│   └── tool-registry/          Tool schemas, permissions, limits, execution
├── database/{migrations,schema}  PostgreSQL + pgvector DDL
├── docs/                       Architecture, setup, API reference
├── tests/                      Cross-package integration tests
└── scripts/                    verify-providers connectivity script
```

## 2. Dual-provider AI router

```
UI / Agent engine
      │  UnifiedChatRequest { messages, taskKind, model?, provider? }
      ▼
┌─────────────────────── ai-router ───────────────────────┐
│ 1. manual override (user picked model/provider)        │
│ 2. task-based route table (reasoning → NVIDIA, …)       │
│ 3. health check (circuit breaker on consecutive fails)  │
│ 4. capability compatibility matrix for fallback         │
│ 5. emit `provider_switch` events — never silent         │
└──────────────┬──────────────────────────┬───────────────┘
               ▼                          ▼
     NVIDIA adapter                Groq adapter
     (integrate.api.nvidia.com)    (api.groq.com/openai/v1)
     OpenAI-compatible streaming   OpenAI-compatible streaming
               └──────── mock adapter (dev only, labelled) ───────┘
```

* **Unified message format** (`shared-types.UnifiedMessage`) is converted to
  each provider's wire format inside its adapter.
* **Streaming**: every adapter yields `StreamChunk` events
  (`delta | usage | done | error | provider_switch`) over one async-iterable
  interface; the API relays them to the browser as SSE.
* **Timeout/retry**: per-request timeout with AbortController; retry once on
  retryable errors (429/5xx/network) with backoff before consulting fallback.
* **Fallback policy**: task-kind compatibility matrix decides whether Groq may
  take over an NVIDIA task. Any switch is surfaced to the user in-chat and in
  the agent dashboard (`provider_switch` event + banner). If a switch would
  materially change capabilities (e.g. deep-research plan with no compatible
  fallback model), the request fails loudly instead of silently degrading.
* **Health**: adapters report `/models` reachability; circuit opens after N
  consecutive failures, half-open probe after cooldown.
* **Usage**: token counters per provider/model persisted to the usage store.

Model ids are **configuration, not constants**: `NVIDIA_MODEL` / `GROQ_MODEL`
are read from env, and `npm run verify:providers` queries each provider's
`/models` endpoint so ids are verified against live API docs at setup time.

## 3. Chat API + streaming

`POST /api/chat` (SSE):
1. validate input (zod), apply rate limit + daily token budget
2. resolve route via ai-router
3. stream `StreamChunk`s to client; persist user + assistant messages
4. on provider failure → fallback chain → `provider_switch` event → continue
5. record usage (provider, model, prompt/completion tokens)

`GET /api/conversations`, `GET /api/conversations/:id`,
`DELETE /api/conversations/:id`, `POST /api/conversations/:id/export`.

## 4. Autonomous agent engine

State machine (persisted after **every** transition — no fake progress):

```
queued → planning → (awaiting_approval)? → running ⇄ paused
                       │                    │
                       │                    ├──→ failed ─(retry)→ running
                       ▼                    ▼
                    failed               completed
                                          cancelled (stop)
```

Execution loop per run:
1. **Plan** — LLM produces a structured `AgentPlan` (JSON) of subtasks; a
   deterministic heuristic planner is the verified fallback so planning never
   hangs. Plan is persisted before execution starts.
2. **Select tool** — LLM picks from the tool registry by JSON tool-call, or
   heuristic matcher in mock mode; tool chosen from registry only.
3. **Execute** — tool runs with schema validation, permission gate, timeout,
   output caps, structured audit log.
4. **Inspect/verify** — output checked (success flag + LLM/heuristic
   verifier); failures retried per retry policy with checkpointing.
5. **Checkpoint** — run state + task results written to store after each step;
   browser refresh / worker restart resumes from checkpoint.
6. **Finalize** — deliverables (files, report) attached; final result
   streamed to dashboard.

Controls map to real engine signals: `pause` (flag checked between steps),
`resume`, `stop` (cancel), `retry`, `approve`/`reject` (approval gate for
dangerous tools: exec, github write, external publish, destructive fs).

Progress UI is driven exclusively by server-pushed run state (`GET
/api/agent/runs/:id` + `GET /api/agent/runs/:id/events` SSE). There are no
client-side timers faking progress.

## 5. Tool registry

Every tool declares:

```ts
{ name, description, inputSchema (JSON Schema),
  permissions: Permission[],        // fs:read fs:write exec net github
  limits: { timeoutMs, maxOutputBytes, maxCalls },
  dangerous: boolean,               // approval gate
  execute(ctx, input) → ToolResult  // { ok, output, artifacts, error? }
}
```

Registry enforces: schema validation → permission check (run policy +
user settings) → call-count/timeout limits → structured audit log entry →
error wrapping. Tools shipped in MVP:

| Tool | Purpose |
|---|---|
| `web.fetch` | open URL, extract text, cite sources |
| `web.search` | web research via configured search endpoint |
| `file.list` / `file.read` / `file.write` | run-scoped workspace (path-jail) |
| `code.run` | run Node/Python script in run workspace, timeout + output cap |
| `report.generate` | markdown report artifact |
| `website.build` | write static site into workspace + preview URL |
| `github.read` / `github.pr` | repo/PR operations via GitHub API (write = dangerous) |
| `archive.zip` | bundle workspace into downloadable ZIP |

**Sandboxing**: `code.run` uses `execFile` (no shell), runs only inside the
run's workspace directory, with timeout and output byte caps. For untrusted
code at scale, run the worker inside Docker (`docker-compose.yml` provides an
isolated worker profile). The production API never exposes a raw shell.

## 6. Persistence

* Repository interface with two drivers:
  * `JsonFileRepository` — default for dev/tests (atomic file writes under
    `DATA_DIR`), zero external dependencies.
  * `PgRepository` — PostgreSQL (Supabase-compatible) when `DATABASE_URL` is
    set; schema in `database/migrations/` including **pgvector** for semantic
    memory retrieval (`memory_embeddings`).
* Entities: users, conversations, messages, agent_runs, agent_tasks,
  tool_executions, memories, usage_events, audit_log.
* All queries are user-scoped (`user_id` isolation on every row).

## 7. Background execution

* Long agent runs execute in the API process by default (dev) or in
  `services/agent-worker` (production profile) which polls the run store and
  claims jobs — durable across restarts via checkpoints.
* Vercel Functions are used only for short request/response endpoints; the
  docs explicitly mark agent execution as requiring the worker deployment
  (Vercel cron is not used as a fake queue).
* Frontend uses SSE for chat and run events; reconnect recovers state via
  `GET /api/agent/runs/:id` (full snapshot) + event replay from cursor.

## 8. Security

* Server-side-only provider keys (never shipped to the client; the web app
  only ever sees `GET /api/config` booleans like `nvidiaConfigured`).
* Optional bearer-token auth (`AUTH_MODE=token`), user-scoped data access.
* Rate limiting (per-IP/user token bucket) + daily token budget.
* zod validation on every route body/query.
* Approval gate for dangerous tools; audit log of every tool call.
* `code.run` isolation as in §5; no unrestricted shell anywhere.
* GitHub Actions `security.yml` runs `npm audit` + lint; secrets only via
  GitHub/Vercel environment variables — never in source.

## 9. Deployment topology

```
GitHub ──push──▶ GitHub Actions (typecheck, lint, test, build, security)
                     │
                     ├──▶ Vercel: apps/web (static) + api routes/serverless*
                     └──▶ Container/Node host: services/api + agent-worker
                                             (durable execution)

* short-lived endpoints only; agent runs are handled by the worker
```

`docker-compose.yml` runs api + worker + postgres for local parity.
