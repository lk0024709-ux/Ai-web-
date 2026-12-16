-- NEXUS AI — core schema (PostgreSQL 15+ / Supabase)
-- Applied via database/migrations; the API uses this schema when DATABASE_URL is set.

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
-- pgvector for semantic memory retrieval (§8)
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  email         TEXT UNIQUE,
  display_name  TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS conversations (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT NOT NULL DEFAULT 'New chat',
  model       TEXT,
  provider    TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role            TEXT NOT NULL CHECK (role IN ('system','user','assistant','tool')),
  content         TEXT NOT NULL,
  provider        TEXT,
  model           TEXT,
  tool_name       TEXT,
  citations       JSONB,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at);

CREATE TABLE IF NOT EXISTS agent_runs (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  objective       TEXT NOT NULL,
  status          TEXT NOT NULL,
  plan            JSONB,
  current_task_id TEXT,
  provider        TEXT,
  model           TEXT,
  usage           JSONB NOT NULL DEFAULT '{}'::jsonb,
  error           TEXT,
  deliverables    JSONB,
  checkpoint_seq  INTEGER NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_runs_user ON agent_runs(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_runs_status ON agent_runs(status);

CREATE TABLE IF NOT EXISTS agent_run_events (
  run_id    UUID NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  seq       INTEGER NOT NULL,
  payload   JSONB NOT NULL,
  at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, seq)
);

CREATE TABLE IF NOT EXISTS tool_executions (
  id             UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  run_id         UUID REFERENCES agent_runs(id) ON DELETE CASCADE,
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id        TEXT,
  tool           TEXT NOT NULL,
  input_summary  TEXT,
  ok             BOOLEAN NOT NULL,
  output_summary TEXT,
  started_at     TIMESTAMPTZ,
  finished_at    TIMESTAMPTZ,
  duration_ms    INTEGER
);
CREATE INDEX IF NOT EXISTS idx_tool_exec_run ON tool_executions(run_id);

CREATE TABLE IF NOT EXISTS memories (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('conversation','project','preference','task','tool')),
  title       TEXT NOT NULL,
  content     TEXT NOT NULL,
  -- semantic retrieval: 1536-dim embedding (adjust dim to your embedding model)
  embedding   vector(1536),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_memories_user ON memories(user_id, kind);
-- HNSW index for pgvector semantic search
CREATE INDEX IF NOT EXISTS idx_memories_embedding ON memories
  USING hnsw (embedding vector_cosine_ops);

CREATE TABLE IF NOT EXISTS usage_events (
  id             UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider       TEXT NOT NULL,
  model          TEXT NOT NULL,
  input_tokens   INTEGER NOT NULL DEFAULT 0,
  output_tokens  INTEGER NOT NULL DEFAULT 0,
  at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_usage_user ON usage_events(user_id, at DESC);

CREATE TABLE IF NOT EXISTS audit_log (
  id         UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  run_id     UUID,
  action     TEXT NOT NULL,
  detail     TEXT NOT NULL,
  at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_log(user_id, at DESC);

-- Semantic memory retrieval helper (cosine similarity)
CREATE OR REPLACE FUNCTION match_memories(
  p_user_id UUID,
  p_embedding vector(1536),
  p_match_count INTEGER DEFAULT 5,
  p_min_similarity DOUBLE PRECISION DEFAULT 0.2
)
RETURNS TABLE (
  id UUID, kind TEXT, title TEXT, content TEXT, similarity DOUBLE PRECISION
) AS $$
  SELECT m.id, m.kind, m.title, m.content,
         1 - (m.embedding <=> p_embedding) AS similarity
  FROM memories m
  WHERE m.user_id = p_user_id AND m.embedding IS NOT NULL
    AND 1 - (m.embedding <=> p_embedding) > p_min_similarity
  ORDER BY m.embedding <=> p_embedding
  LIMIT p_match_count;
$$ LANGUAGE sql STABLE;
