# NEXUS AI

**Advanced AI chat platform + autonomous agent system.**

React + TypeScript + Vite frontend, Express/SSE API, a genuine autonomous
agent engine with a modular tool registry, and a dual-provider AI router
(NVIDIA Nemotron + Groq) with capability-aware fallback.

```
nexus-ai/
├── apps/web/               React chat + agent workspace UI (Tailwind, shadcn-style)
├── services/api/           SSE chat, conversations, agent runs, files, memory, usage
├── services/agent-worker/  Durable background worker for long-running agent jobs
├── packages/
│   ├── shared-types/       Unified message/run/tool types
│   ├── provider-adapters/  NVIDIA + Groq + mock adapters (OpenAI-compatible SSE)
│   ├── ai-router/          Task-based routing, fallback, health, usage tracking
│   └── tool-registry/      Tools: files, code exec, web, report, website, github, zip
├── database/migrations/    PostgreSQL + pgvector schema
├── docs/                   Architecture, setup, API reference
├── tests/                  Unit + integration tests (40 passing)
└── .github/workflows/      CI, deploy, security
```

## Quick start

```bash
npm install
cp .env.example .env      # add NVIDIA_API_KEY / GROQ_API_KEY (optional)
npm run dev               # API :8787 + Web :5173
```

Without API keys the app runs in **clearly-labelled mock mode** so the full
chat/agent/tool/persistence stack works offline. Add keys for real Nemotron &
Groq responses, then verify connectivity:

```bash
npm run verify:providers   # queries /models and validates configured model ids
```

## Features

- **Streaming chat** — SSE streaming, markdown + syntax-highlighted code,
  copy code, regenerate, export, attachments, voice input (Web Speech API).
- **Dual-provider router** — NVIDIA Nemotron (reasoning/coding/research) and
  Groq (fast chat), task-based selection, circuit-breaker health, configurable
  fallback. Provider switches are **never silent** — they surface as
  `provider_switch` events in chat and the agent dashboard.
- **Autonomous Agent Mode** — plan → select tools → execute → verify →
  checkpoint, with pause / resume / stop / retry / approve / reject controls.
  Every dashboard update is real persisted backend state (no fake progress).
- **Tool registry** — structured JSON-Schema inputs, permission gates,
  call limits, timeouts, approval for dangerous tools, audit logs. Tools:
  `file.read/write/list`, `code.run` (sandboxed cwd + timeout, no shell),
  `web.fetch`, `report.generate`, `website.build`, `github.read/pr`,
  `archive.zip`.
- **Persistence** — JSON store for dev; PostgreSQL + pgvector migrations for
  production (semantic memory). User-scoped isolation on every entity.
- **Security** — server-side-only API keys, optional bearer auth, rate
  limiting, zod validation everywhere, path-jail for workspace files,
  approval gate for exec/GitHub writes, GitHub secret scanning in CI.

## Scripts

| Command | Purpose |
|---|---|
| `npm run dev` | API + web dev servers |
| `npm test` | vitest unit + integration tests |
| `npm run typecheck` | TypeScript validation |
| `npm run lint` | ESLint |
| `npm run build` | Production build (web + API bundle) |
| `npm run verify:providers` | Live NVIDIA/Groq `/models` verification |
| `npm run worker` | Standalone durable agent worker |

## Deployment

- **Web** → Vercel (static build of `apps/web`; `.github/workflows/deploy.yml`).
- **API + worker** → any Node host or `docker compose up` (Postgres with
  pgvector included). Long-running agent jobs execute in the **worker**,
  never in short-lived serverless functions — see `docs/ARCHITECTURE.md` §7.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — system design, router, agent
  state machine, security model, deployment topology
- [docs/SETUP.md](docs/SETUP.md) — environment configuration, provider
  verification, Vercel/GitHub setup
- [docs/API.md](docs/API.md) — HTTP + SSE API reference
