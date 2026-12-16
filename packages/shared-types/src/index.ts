/**
 * NEXUS AI — shared type definitions.
 * Single source of truth for messages, runs, tools and events.
 */

// ---------------- Providers & models ----------------

export type ProviderId = 'nvidia' | 'groq' | 'mock';

export interface ModelInfo {
  id: string;
  provider: ProviderId;
  label: string;
  /** Task kinds this model is considered capable of. */
  capabilities: TaskKind[];
  contextWindow?: number;
}

/** Task categories used for routing decisions. */
export type TaskKind =
  | 'reasoning'
  | 'coding'
  | 'research'
  | 'conversation'
  | 'summarization'
  | 'lightweight';

// ---------------- Chat messages ----------------

export type Role = 'system' | 'user' | 'assistant' | 'tool';

export interface Citation {
  title: string;
  url: string;
  snippet?: string;
}

export interface UnifiedMessage {
  id: string;
  role: Role;
  content: string;
  /** Set on assistant messages produced by a provider. */
  provider?: ProviderId;
  model?: string;
  citations?: Citation[];
  createdAt: string;
  /** For role === 'tool': name of the tool that produced the content. */
  toolName?: string;
}

export interface Conversation {
  id: string;
  userId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  model?: string;
  provider?: ProviderId;
}

// ---------------- Streaming protocol ----------------

export type StreamChunk =
  | { type: 'delta'; text: string }
  | { type: 'usage'; inputTokens: number; outputTokens: number }
  | { type: 'done'; finishReason: string }
  | { type: 'error'; code: string; message: string; retryable: boolean }
  | {
      type: 'provider_switch';
      from: ProviderId;
      to: ProviderId;
      reason: string;
      /** True when the switch may change task capabilities. */
      materialChange: boolean;
    };

export interface ChatRequestPayload {
  conversationId?: string;
  messages: Pick<UnifiedMessage, 'role' | 'content'>[];
  /** Optional manual overrides — always win over auto-routing. */
  provider?: ProviderId;
  model?: string;
  taskKind?: TaskKind;
}

// ---------------- AI router ----------------

export interface RouteDecision {
  provider: ProviderId;
  model: string;
  /** How the decision was made — surfaced in logs/UI. */
  reason: 'manual' | 'task-kind' | 'fallback' | 'default';
  /** Ordered fallback chain (may be empty). */
  fallbacks: { provider: ProviderId; model: string; reason: string }[];
}

export interface ProviderHealth {
  provider: ProviderId;
  healthy: boolean;
  lastCheckedAt: string;
  consecutiveFailures: number;
  lastError?: string;
}

// ---------------- Agent runs ----------------

export type RunStatus =
  | 'queued'
  | 'planning'
  | 'awaiting_approval'
  | 'running'
  | 'paused'
  | 'verifying'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type TaskStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped';

export interface AgentTask {
  id: string;
  title: string;
  detail: string;
  /** Registry tool name this task will use (if any). */
  tool?: string;
  status: TaskStatus;
  /** Result summary of the completed task. */
  result?: string;
  error?: string;
  attempts: number;
  maxAttempts: number;
  /** Whether this task needs explicit user approval before running. */
  requiresApproval: boolean;
  approved?: boolean;
}

export interface AgentPlan {
  objective: string;
  tasks: AgentTask[];
  provider: ProviderId;
  model: string;
  /** Free-text rationale shown in the dashboard. */
  rationale?: string;
}

export interface ToolExecutionLog {
  id: string;
  runId: string;
  taskId?: string;
  tool: string;
  inputSummary: string;
  ok: boolean;
  outputSummary: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  byProvider: Partial<Record<ProviderId, { input: number; output: number }>>;
}

export interface AgentRun {
  id: string;
  userId: string;
  objective: string;
  status: RunStatus;
  plan?: AgentPlan;
  currentTaskId?: string;
  provider: ProviderId;
  model: string;
  usage: TokenUsage;
  logs: ToolExecutionLog[];
  events: AgentRunEvent[];
  error?: string;
  /** Final deliverable paths / report text. */
  deliverables?: string[];
  createdAt: string;
  updatedAt: string;
  /** Checkpoint: allows resume after refresh/restart. */
  checkpointSeq: number;
}

export type AgentRunEvent =
  | { seq: number; at: string; kind: 'status'; status: RunStatus; message?: string }
  | { seq: number; at: string; kind: 'plan'; plan: AgentPlan }
  | { seq: number; at: string; kind: 'task_start'; taskId: string; title: string }
  | { seq: number; at: string; kind: 'task_done'; taskId: string; ok: boolean; summary: string }
  | { seq: number; at: string; kind: 'tool'; log: ToolExecutionLog }
  | { seq: number; at: string; kind: 'log'; level: 'info' | 'warn' | 'error'; message: string }
  | { seq: number; at: string; kind: 'provider_switch'; from: ProviderId; to: ProviderId; reason: string }
  | { seq: number; at: string; kind: 'usage'; usage: TokenUsage }
  | { seq: number; at: string; kind: 'done'; status: RunStatus; deliverables?: string[] };

/** Distributive Omit so unions stay unions (event constructors omit seq/at). */
export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type AgentRunEventInput = DistributiveOmit<AgentRunEvent, 'seq' | 'at'>;

export type RunControlAction =
  | 'start'
  | 'pause'
  | 'resume'
  | 'stop'
  | 'retry'
  | 'approve'
  | 'reject';

export interface CreateRunPayload {
  objective: string;
  provider?: ProviderId;
  model?: string;
  /** Autonomy level decides approval gating for dangerous tools. */
  autonomy?: 'supervised' | 'semi' | 'full';
}

// ---------------- Tool registry ----------------

export type Permission = 'fs:read' | 'fs:write' | 'exec' | 'net' | 'github';

export interface ToolLimits {
  timeoutMs: number;
  maxOutputBytes: number;
  maxCalls: number;
}

export interface ToolResult {
  ok: boolean;
  output: string;
  /** Workspace-relative artifact paths produced by the tool. */
  artifacts?: string[];
  error?: string;
  /** Structured data other tools / the model may consume. */
  data?: Record<string, unknown>;
}

export interface ToolContext {
  runId: string;
  taskId?: string;
  userId: string;
  /** Absolute workspace root for this run (path-jail). */
  workspaceRoot: string;
  /** Permission set granted to this run. */
  permissions: Set<Permission>;
  signal: AbortSignal;
  log: (entry: { tool: string; inputSummary: string; ok: boolean; outputSummary: string; startedAt?: string }) => void;
}

export interface ToolDefinition {
  name: string;
  description: string;
  /** JSON Schema for input validation. */
  inputSchema: Record<string, unknown>;
  permissions: Permission[];
  limits: ToolLimits;
  /** Dangerous tools require approval unless autonomy === 'full'. */
  dangerous: boolean;
  execute: (ctx: ToolContext, input: Record<string, unknown>) => Promise<ToolResult>;
}

// ---------------- Settings ----------------

export interface UserSettings {
  primaryProvider: ProviderId;
  fallbackProvider: ProviderId;
  defaultModel?: string;
  autonomy: 'supervised' | 'semi' | 'full';
  toolPermissions: Record<Permission, boolean>;
  theme: 'dark' | 'light' | 'system';
  language: string;
  memoryEnabled: boolean;
}

export const DEFAULT_SETTINGS: UserSettings = {
  primaryProvider: 'nvidia',
  fallbackProvider: 'groq',
  autonomy: 'semi',
  toolPermissions: { 'fs:read': true, 'fs:write': true, exec: false, net: true, github: false },
  theme: 'dark',
  language: 'en',
  memoryEnabled: true,
};

// ---------------- API envelopes ----------------

export interface ApiError {
  error: string;
  code: string;
  details?: unknown;
}

export interface ProviderStatusResponse {
  nvidia: { configured: boolean; model?: string; healthy: boolean; lastError?: string };
  groq: { configured: boolean; model?: string; healthy: boolean; lastError?: string };
  mock: { enabled: boolean };
}
