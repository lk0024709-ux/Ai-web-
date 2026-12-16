/**
 * Repository layer — JSON file store for dev/tests, PostgreSQL for prod.
 * Every entity is user-scoped; all methods take userId explicitly.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AgentRun, Conversation, UnifiedMessage, UserSettings } from '@nexus/shared-types';
import { DEFAULT_SETTINGS } from '@nexus/shared-types';

export interface UsageRecord {
  id: string;
  userId: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  at: string;
}

export interface MemoryRecord {
  id: string;
  userId: string;
  kind: 'conversation' | 'project' | 'preference' | 'task' | 'tool';
  title: string;
  content: string;
  createdAt: string;
}

export interface AuditRecord {
  id: string;
  userId: string;
  runId?: string;
  action: string;
  detail: string;
  at: string;
}

export interface Repository {
  // conversations
  listConversations(userId: string): Promise<Conversation[]>;
  getConversation(userId: string, id: string): Promise<Conversation | undefined>;
  createConversation(userId: string, c: Omit<Conversation, 'id' | 'userId' | 'createdAt' | 'updatedAt'>): Promise<Conversation>;
  updateConversation(userId: string, id: string, patch: Partial<Conversation>): Promise<Conversation | undefined>;
  deleteConversation(userId: string, id: string): Promise<boolean>;
  // messages
  listMessages(userId: string, conversationId: string): Promise<UnifiedMessage[]>;
  appendMessage(userId: string, conversationId: string, msg: UnifiedMessage): Promise<void>;
  // agent runs
  listRuns(userId: string): Promise<AgentRun[]>;
  getRun(userId: string, id: string): Promise<AgentRun | undefined>;
  /** Global fetch by id (worker needs it before user context is known). */
  getRunById(id: string): Promise<AgentRun | undefined>;
  saveRun(run: AgentRun): Promise<void>;
  // settings
  getSettings(userId: string): Promise<UserSettings>;
  saveSettings(userId: string, s: UserSettings): Promise<void>;
  // usage / memory / audit
  recordUsage(u: Omit<UsageRecord, 'id'>): Promise<void>;
  listUsage(userId: string, limit?: number): Promise<UsageRecord[]>;
  listMemories(userId: string, kind?: MemoryRecord['kind']): Promise<MemoryRecord[]>;
  addMemory(m: Omit<MemoryRecord, 'id' | 'createdAt'>): Promise<MemoryRecord>;
  deleteMemory(userId: string, id: string): Promise<boolean>;
  audit(a: Omit<AuditRecord, 'id' | 'at'>): Promise<void>;
  listAudit(userId: string, limit?: number): Promise<AuditRecord[]>;
}

interface DbShape {
  conversations: Conversation[];
  messages: Record<string, UnifiedMessage[]>; // conversationId -> msgs
  runs: AgentRun[];
  settings: Record<string, UserSettings>;
  usage: UsageRecord[];
  memories: MemoryRecord[];
  audit: AuditRecord[];
}

const EMPTY: DbShape = {
  conversations: [],
  messages: {},
  runs: [],
  settings: {},
  usage: [],
  memories: [],
  audit: [],
};

/**
 * Atomic JSON-file repository. Writes are serialized through a queue and
 * use write-to-temp + rename so readers never observe partial files.
 */
export class JsonFileRepository implements Repository {
  private db: DbShape = structuredClone(EMPTY);
  private writeQueue: Promise<void> = Promise.resolve();
  private loaded = false;

  constructor(private dataDir: string) {}

  private get file() {
    return path.join(this.dataDir, 'nexus-db.json');
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      this.db = { ...structuredClone(EMPTY), ...(JSON.parse(raw) as DbShape) };
    } catch {
      this.db = structuredClone(EMPTY);
    }
    this.loaded = true;
  }

  private persist(): Promise<void> {
    const snapshot = () => JSON.stringify(this.db);
    this.writeQueue = this.writeQueue.then(async () => {
      await fs.mkdir(this.dataDir, { recursive: true });
      const tmp = `${this.file}.tmp`;
      await fs.writeFile(tmp, snapshot(), 'utf8');
      await fs.rename(tmp, this.file);
    });
    return this.writeQueue;
  }

  // ---- conversations ----
  async listConversations(userId: string): Promise<Conversation[]> {
    await this.load();
    return this.db.conversations.filter((c) => c.userId === userId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  async getConversation(userId: string, id: string): Promise<Conversation | undefined> {
    await this.load();
    return this.db.conversations.find((c) => c.id === id && c.userId === userId);
  }
  async createConversation(
    userId: string,
    c: Omit<Conversation, 'id' | 'userId' | 'createdAt' | 'updatedAt'>,
  ): Promise<Conversation> {
    await this.load();
    const now = new Date().toISOString();
    const conv: Conversation = { ...c, id: randomUUID(), userId, createdAt: now, updatedAt: now };
    this.db.conversations.push(conv);
    this.db.messages[conv.id] = [];
    await this.persist();
    return conv;
  }
  async updateConversation(userId: string, id: string, patch: Partial<Conversation>): Promise<Conversation | undefined> {
    await this.load();
    const conv = this.db.conversations.find((c) => c.id === id && c.userId === userId);
    if (!conv) return undefined;
    Object.assign(conv, patch, { updatedAt: new Date().toISOString() });
    await this.persist();
    return conv;
  }
  async deleteConversation(userId: string, id: string): Promise<boolean> {
    await this.load();
    const before = this.db.conversations.length;
    this.db.conversations = this.db.conversations.filter((c) => !(c.id === id && c.userId === userId));
    delete this.db.messages[id];
    await this.persist();
    return this.db.conversations.length < before;
  }

  // ---- messages ----
  async listMessages(userId: string, conversationId: string): Promise<UnifiedMessage[]> {
    await this.load();
    const conv = this.db.conversations.find((c) => c.id === conversationId && c.userId === userId);
    if (!conv) return [];
    return this.db.messages[conversationId] ?? [];
  }
  async appendMessage(userId: string, conversationId: string, msg: UnifiedMessage): Promise<void> {
    await this.load();
    const conv = this.db.conversations.find((c) => c.id === conversationId && c.userId === userId);
    if (!conv) throw new Error('conversation not found');
    (this.db.messages[conversationId] ??= []).push(msg);
    conv.updatedAt = new Date().toISOString();
    await this.persist();
  }

  // ---- runs ----
  async listRuns(userId: string): Promise<AgentRun[]> {
    await this.load();
    // '*' = all users (engine restart-recovery only)
    const rows = userId === '*' ? this.db.runs : this.db.runs.filter((r) => r.userId === userId);
    return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async getRun(userId: string, id: string): Promise<AgentRun | undefined> {
    await this.load();
    return this.db.runs.find((r) => r.id === id && r.userId === userId);
  }
  async getRunById(id: string): Promise<AgentRun | undefined> {
    await this.load();
    return this.db.runs.find((r) => r.id === id);
  }
  async saveRun(run: AgentRun): Promise<void> {
    await this.load();
    const idx = this.db.runs.findIndex((r) => r.id === run.id);
    run.updatedAt = new Date().toISOString();
    if (idx >= 0) this.db.runs[idx] = run;
    else this.db.runs.push(run);
    await this.persist();
  }

  // ---- settings ----
  async getSettings(userId: string): Promise<UserSettings> {
    await this.load();
    return this.db.settings[userId] ?? { ...DEFAULT_SETTINGS };
  }
  async saveSettings(userId: string, s: UserSettings): Promise<void> {
    await this.load();
    this.db.settings[userId] = s;
    await this.persist();
  }

  // ---- usage / memory / audit ----
  async recordUsage(u: Omit<UsageRecord, 'id'>): Promise<void> {
    await this.load();
    this.db.usage.push({ ...u, id: randomUUID() });
    if (this.db.usage.length > 20_000) this.db.usage.splice(0, this.db.usage.length - 20_000);
    await this.persist();
  }
  async listUsage(userId: string, limit = 200): Promise<UsageRecord[]> {
    await this.load();
    return this.db.usage.filter((u) => u.userId === userId).slice(-limit);
  }
  async listMemories(userId: string, kind?: MemoryRecord['kind']): Promise<MemoryRecord[]> {
    await this.load();
    return this.db.memories
      .filter((m) => m.userId === userId && (!kind || m.kind === kind))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async addMemory(m: Omit<MemoryRecord, 'id' | 'createdAt'>): Promise<MemoryRecord> {
    await this.load();
    const rec: MemoryRecord = { ...m, id: randomUUID(), createdAt: new Date().toISOString() };
    this.db.memories.push(rec);
    await this.persist();
    return rec;
  }
  async deleteMemory(userId: string, id: string): Promise<boolean> {
    await this.load();
    const before = this.db.memories.length;
    this.db.memories = this.db.memories.filter((m) => !(m.id === id && m.userId === userId));
    await this.persist();
    return this.db.memories.length < before;
  }
  async audit(a: Omit<AuditRecord, 'id' | 'at'>): Promise<void> {
    await this.load();
    this.db.audit.push({ ...a, id: randomUUID(), at: new Date().toISOString() });
    if (this.db.audit.length > 10_000) this.db.audit.splice(0, this.db.audit.length - 10_000);
    await this.persist();
  }
  async listAudit(userId: string, limit = 200): Promise<AuditRecord[]> {
    await this.load();
    return this.db.audit.filter((a) => a.userId === userId).slice(-limit);
  }
}
