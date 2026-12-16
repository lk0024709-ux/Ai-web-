/**
 * Application context — wires adapters, router, tool registry, repository
 * and agent engine together. Built once per process.
 */
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { AirRouter } from '@nexus/ai-router';
import { buildAdapters } from '@nexus/provider-adapters';
import { ToolRegistry, defaultTools } from '@nexus/tool-registry';
import type { ProviderId, Permission, UserSettings, ToolContext, ToolExecutionLog } from '@nexus/shared-types';
import { DEFAULT_SETTINGS } from '@nexus/shared-types';
import { JsonFileRepository, type Repository } from './db/repository.js';
import { AgentEngine } from './agent/engine.js';

export interface AppContext {
  repo: Repository;
  router: AirRouter;
  registry: ToolRegistry;
  engine: AgentEngine;
  dataDir: string;
  workspaceRoot: (runId: string) => string;
  ensureWorkspace: (runId: string) => Promise<string>;
  /** Resolve permission set for a user's settings. */
  permissionsFor: (settings: UserSettings) => Set<Permission>;
  makeToolContext: (opts: {
    runId: string;
    taskId?: string;
    userId: string;
    settings: UserSettings;
    signal: AbortSignal;
    logSink?: (log: ToolExecutionLog) => void;
  }) => ToolContext;
}

export function createContext(env: NodeJS.ProcessEnv = process.env): AppContext {
  const dataDir = path.resolve(env.DATA_DIR ?? './data');
  const repo: Repository = new JsonFileRepository(dataDir);

  const { adapters } = buildAdapters(env);
  const usageSink = {
    onUsage: (u: { provider: ProviderId; model: string; inputTokens: number; outputTokens: number }) => {
      void repo.recordUsage({
        userId: 'local',
        provider: u.provider,
        model: u.model,
        inputTokens: u.inputTokens,
        outputTokens: u.outputTokens,
        at: new Date().toISOString(),
      });
    },
  };

  const router = new AirRouter({
    adapters,
    primary: 'nvidia',
    fallback: 'groq',
    fallbackEnabled: env.FALLBACK_ENABLED !== 'false',
    ...usageSink,
  });

  const registry = new ToolRegistry();
  registry.registerAll(defaultTools());

  const workspaceRoot = (runId: string) => path.join(dataDir, 'workspaces', runId);
  const ensureWorkspace = async (runId: string) => {
    const root = workspaceRoot(runId);
    await fs.mkdir(root, { recursive: true });
    return root;
  };

  const permissionsFor = (settings: UserSettings): Set<Permission> => {
    const granted = new Set<Permission>();
    for (const [k, v] of Object.entries(settings.toolPermissions) as [Permission, boolean][]) {
      if (v) granted.add(k);
    }
    // Autonomy shortcuts
    if (settings.autonomy === 'full') {
      granted.add('fs:read');
      granted.add('fs:write');
      granted.add('net');
      granted.add('exec');
      granted.add('github');
    }
    if (settings.autonomy === 'supervised') {
      granted.delete('exec');
      granted.delete('github');
    }
    return granted;
  };

  const makeToolContext: AppContext['makeToolContext'] = ({ runId, taskId, userId, settings, signal, logSink }) => {
    const root = workspaceRoot(runId);
    return {
      runId,
      taskId,
      userId,
      workspaceRoot: root,
      permissions: permissionsFor(settings),
      signal,
      log: (entry) => {
        const started = entry.startedAt ?? new Date().toISOString();
        const full: ToolExecutionLog = {
          id: `${runId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          runId,
          taskId,
          tool: entry.tool,
          inputSummary: entry.inputSummary,
          ok: entry.ok,
          outputSummary: entry.outputSummary,
          startedAt: started,
          finishedAt: new Date().toISOString(),
          durationMs: Math.max(0, Date.now() - Date.parse(started)),
        };
        logSink?.(full);
      },
    };
  };

  const engine = new AgentEngine({ repo, router, registry, ensureWorkspace, makeToolContext, dataDir });

  return {
    repo,
    router,
    registry,
    engine,
    dataDir,
    workspaceRoot,
    ensureWorkspace,
    permissionsFor,
    makeToolContext,
  };
}

export { DEFAULT_SETTINGS };
