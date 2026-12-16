# NEXUS AI — Setup Guide

## 1. Prerequisites

- Node.js ≥ 20 (CI uses 22)
- npm 10+
- (Production) PostgreSQL 15+ with `pgvector`, or use `docker compose up`

## 2. Install & run

```bash
npm install
cp .env.example .env
npm run dev
```

- Web: http://localhost:5173
- API: http://localhost:8787/api/health

## 3. Provider configuration

The app integrates two providers:

| Provider | Endpoint (default) | Used for |
|---|---|---|
| NVIDIA API | `https://integrate.api.nvidia.com/v1` | reasoning, agent planning, coding, research |
| Groq | `https://api.groq.com/openai/v1` | fast chat, summarization, lightweight tasks |

Both speak the OpenAI-compatible chat-completions protocol; adapters live in
`packages/provider-adapters/`.

### Verify model ids — do not assume them

Model availability changes over time. **Never hardcode an id you haven't
verified.** With keys in `.env`:

```bash
npm run verify:providers
```

This queries `GET {base}/models` on each provider and checks that your
configured `NVIDIA_MODEL` / `GROQ_MODEL` exist. It prints available ids if
the configured one is missing.

```env
NVIDIA_API_KEY=nvapi-...        # from build.nvidia.com
NVIDIA_MODEL=<verified-id>      # set after running verify:providers
GROQ_API_KEY=gsk_...            # from console.groq.com
GROQ_MODEL=llama-3.3-70b-versatile  # verify via /openai/v1/models
```

Keys are **server-side only** — never exposed through any API response and
never committed (`.env` is gitignored; CI scans for key patterns).

### No keys? Mock mode

If neither key is set (and `ALLOW_MOCK_PROVIDER=true`), a clearly-labeled
mock provider powers the app: UI badges show “Mock (dev)”, responses begin
with `[mock provider …]`. The full streaming/routing/agent stack stays
functional for development.

## 4. Auth & rate limiting

```env
AUTH_MODE=off        # dev: single local user
AUTH_MODE=token      # require Authorization: Bearer $APP_TOKEN
APP_TOKEN=change-me
RATE_LIMIT_PER_MIN=60
DAILY_TOKEN_BUDGET=2000000
```

## 5. Database (optional)

Dev uses an atomic JSON store under `DATA_DIR` (default `./data`) — zero
setup. For production:

```bash
docker compose up -d postgres   # pgvector image + migrations applied
```

```env
DATABASE_URL=postgresql://user:pass@host:5432/nexus
```

Migrations: `database/migrations/001_init.sql` (includes pgvector + a
`match_memories()` cosine-similarity helper for semantic retrieval).

## 6. Background execution

Long agent runs must not live in serverless functions. Two supported modes:

1. **Inline (dev default)** — API executes runs in-process.
2. **Durable worker (production)** — `npm run worker` (or the
   `agent-worker` compose service) claims active runs from the shared store
   and executes them with checkpoint/resume. The API only serves HTTP/SSE.

Restart recovery: `AgentEngine.recoverActiveRuns()` re-queues runs left in
`running/planning` states on boot; completed tasks are skipped.

## 7. GitHub Actions

| Workflow | Trigger | What it does |
|---|---|---|
| `ci.yml` | push/PR to main | install → typecheck → lint → test → build; provider verification when secrets exist |
| `deploy.yml` | push to main | build + Vercel deploy (requires `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` secrets) |
| `security.yml` | push/PR + weekly | `npm audit`, API-key pattern scan, `.env` ignore check |

Repository secrets/variables to configure:

- `NVIDIA_API_KEY`, `GROQ_API_KEY` (secrets)
- `NVIDIA_MODEL`, `GROQ_MODEL` (variables — set to verified ids)
- `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` (deployment)

## 8. Vercel

1. Import the repo in Vercel; set **Root Directory** to `apps/web`.
2. Build command `npm run build` (workspace root install), output `dist`.
3. Add env vars only for non-secret config; secrets for the API belong on
   the API host, not in the web project.
4. Point the web app at your API origin via `API_PROXY_TARGET` (dev) or a
   reverse-proxy path `/api` (prod).

## 9. Troubleshooting

| Symptom | Fix |
|---|---|
| Responses start with `[mock provider …]` | keys missing/unset — see §3 |
| `verify:providers` says model not found | update `NVIDIA_MODEL`/`GROQ_MODEL` from the printed list |
| Provider banner shows unhealthy | check key validity / quota; circuit auto-recovers after cooldown |
| Agent tasks using `web.fetch` fail | outbound network restricted or URL blocked — errors appear in Tool Logs |
| SSE chat disconnects immediately | proxy buffering — ensure `X-Accel-Buffering: no` passthrough (vite proxy configured) |
