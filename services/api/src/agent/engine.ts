/**
 * Autonomous agent engine.
 *
 * Real backend state only: every progress update is a persisted run-status
 * transition. The engine plans via the AI router (heuristic fallback keeps
 * planning functional without keys), executes registry tools under permission
 * + approval gates, checkpoints after every step, and supports
 * pause/resume/stop/retry/approve/reject via in-process control signals
 * (durable through the persisted `status` field across restarts).
 */
import { randomUUID } from 'node:crypto';
import type {
  AgentPlan,
  AgentRun,
  AgentRunEvent,
  AgentRunEventInput,
  AgentTask,
  CreateRunPayload,
  RunControlAction,
  ToolContext,
  ToolExecutionLog,
  UserSettings,
} from '@nexus/shared-types';
import { DEFAULT_SETTINGS } from '@nexus/shared-types';
import type { AirRouter } from '@nexus/ai-router';
import type { ToolRegistry } from '@nexus/tool-registry';
import type { Repository } from '../db/repository.js';

export interface EngineDeps {
  repo: Repository;
  router: AirRouter;
  registry: ToolRegistry;
  ensureWorkspace: (runId: string) => Promise<string>;
  makeToolContext: (opts: {
    runId: string;
    taskId?: string;
    userId: string;
    settings: UserSettings;
    signal: AbortSignal;
    logSink?: (log: ToolExecutionLog) => void;
  }) => ToolContext;
  dataDir: string;
}

interface ControlState {
  paused: boolean;
  stopped: boolean;
  /** taskId → approval decision (in-memory fast path; repo is durable copy) */
  approvals: Map<string, boolean>;
  abort: AbortController;
  running: boolean;
}

const ACTIVE_STATUSES = new Set(['queued', 'planning', 'running', 'paused', 'awaiting_approval', 'verifying']);

export class AgentEngine {
  private controls = new Map<string, ControlState>();
  private listeners = new Map<string, Set<(run: AgentRun) => void>>();

  constructor(private deps: EngineDeps) {}

  // ---------- pub/sub for SSE ----------
  subscribe(runId: string, cb: (run: AgentRun) => void): () => void {
    if (!this.listeners.has(runId)) this.listeners.set(runId, new Set());
    this.listeners.get(runId)!.add(cb);
    return () => this.listeners.get(runId)?.delete(cb);
  }

  private emit(run: AgentRun): void {
    for (const cb of this.listeners.get(run.id) ?? []) {
      try {
        cb(run);
      } catch {
        /* listener errors must not break the engine */
      }
    }
  }

  private pushEvent(run: AgentRun, event: AgentRunEventInput): void {
    run.checkpointSeq += 1;
    run.events.push({ ...event, seq: run.checkpointSeq, at: new Date().toISOString() } as AgentRunEvent);
    if (run.events.length > 500) run.events.splice(0, run.events.length - 500);
  }

  private async persist(run: AgentRun): Promise<void> {
    run.updatedAt = new Date().toISOString();
    await this.deps.repo.saveRun(run);
    this.emit(run);
  }

  private ctrlOf(runId: string): ControlState {
    let c = this.controls.get(runId);
    if (!c) {
      c = { paused: false, stopped: false, approvals: new Map(), abort: new AbortController(), running: false };
      this.controls.set(runId, c);
    }
    return c;
  }

  // ---------- lifecycle ----------

  async createRun(userId: string, payload: CreateRunPayload, settings: UserSettings = DEFAULT_SETTINGS): Promise<AgentRun> {
    const run: AgentRun = {
      id: randomUUID(),
      userId,
      objective: payload.objective,
      status: 'queued',
      provider: payload.provider ?? settings.primaryProvider,
      model: payload.model ?? settings.defaultModel ?? '',
      usage: { inputTokens: 0, outputTokens: 0, byProvider: {} },
      logs: [],
      events: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      checkpointSeq: 0,
    };
    this.pushEvent(run, { kind: 'status', status: 'queued', message: 'Run queued' });
    await this.persist(run);
    void this.execute(userId, run.id, settings, payload.autonomy ?? settings.autonomy);
    return run;
  }

  /**
   * Main execution loop. Safe to re-enter after restart: run state is
   * re-read from the store before every task, completed tasks are skipped,
   * and only pending/failed work is redone (checkpoint resume).
   */
  async execute(userId: string, runId: string, settings: UserSettings, autonomy: 'supervised' | 'semi' | 'full'): Promise<void> {
    const ctrl = this.ctrlOf(runId);
    if (ctrl.running) return;
    ctrl.running = true;
    ctrl.stopped = false;
    ctrl.paused = false;

    const abort = ctrl.abort;

    try {
      await this.deps.ensureWorkspace(runId);

      // ---- Phase 1: planning ----
      let run = await this.deps.repo.getRun(userId, runId);
      if (!run) return;

      if (!run.plan || run.plan.tasks.length === 0) {
        run.status = 'planning';
        this.pushEvent(run, { kind: 'status', status: 'planning', message: 'Planning objective…' });
        await this.persist(run);

        const plan = await this.plan(run, abort.signal);
        run.plan = plan;
        run.provider = plan.provider;
        run.model = plan.model;
        this.pushEvent(run, { kind: 'plan', plan });
        this.pushEvent(run, {
          kind: 'log',
          level: 'info',
          message: `Plan created: ${plan.tasks.length} tasks via ${plan.provider}${plan.model ? `/${plan.model}` : ''}`,
        });
        await this.persist(run);
      }

      // ---- Phase 2: plan-level approval gate (supervised autonomy) ----
      if (autonomy === 'supervised') {
        const undecided = run.plan.tasks.filter((t) => t.requiresApproval && t.approved === undefined);
        if (undecided.length > 0) {
          run.status = 'awaiting_approval';
          this.pushEvent(run, {
            kind: 'status',
            status: 'awaiting_approval',
            message: `Waiting for approval of ${undecided.length} flagged task(s)`,
          });
          await this.persist(run);

          const decided = await this.waitForApprovals(runId, run.plan.tasks.map((t) => t.id), abort.signal);
          run = (await this.deps.repo.getRun(userId, runId))!;
          if (!run) return;
          // merge in-memory decisions (they were also persisted by control())
          if (run.plan) {
            for (const t of run.plan.tasks) {
              const d = decided.get(t.id);
              if (d !== undefined) t.approved = d;
            }
          }
          if (ctrl.stopped || run.plan?.tasks.some((t) => t.requiresApproval && t.approved === false)) {
            run.status = 'cancelled';
            this.pushEvent(run, { kind: 'status', status: 'cancelled', message: 'Approval rejected' });
            await this.persist(run);
            return;
          }
        }
      }

      // ---- Phase 3: execute tasks (fresh read each iteration) ----
      run.status = 'running';
      this.pushEvent(run, { kind: 'status', status: 'running', message: 'Execution started' });
      await this.persist(run);

      for (let i = 0; ; i++) {
        // re-read: control() may have mutated the plan (approvals) meanwhile
        run = await this.deps.repo.getRun(userId, runId);
        if (!run?.plan) return;
        if (i >= run.plan.tasks.length) break;

        if (ctrl.stopped) {
          run.status = 'cancelled';
          this.pushEvent(run, { kind: 'status', status: 'cancelled', message: 'Stopped by user' });
          await this.persist(run);
          return;
        }
        while (ctrl.paused && !ctrl.stopped) {
          const fresh = await this.deps.repo.getRun(userId, runId);
          if (fresh && fresh.status !== 'paused') {
            fresh.status = 'paused';
            this.pushEvent(fresh, { kind: 'status', status: 'paused', message: 'Paused by user' });
            await this.persist(fresh);
          }
          await sleep(300);
        }
        if (ctrl.stopped) {
          run.status = 'cancelled';
          this.pushEvent(run, { kind: 'status', status: 'cancelled', message: 'Stopped by user' });
          await this.persist(run);
          return;
        }

        const task = run.plan.tasks[i]!;
        if (task.status === 'completed' || task.status === 'skipped') continue;

        // resume-after-pause status
        if (run.status !== 'running') {
          run.status = 'running';
          await this.persist(run);
        }

        task.attempts += 1;
        task.status = 'running';
        run.currentTaskId = task.id;
        this.pushEvent(run, { kind: 'task_start', taskId: task.id, title: task.title });
        await this.persist(run);

        const attempt = await this.runTask(run, task, settings, autonomy, abort.signal);

        if (attempt.ok) {
          task.status = 'completed';
          task.result = attempt.summary;
          this.pushEvent(run, { kind: 'task_done', taskId: task.id, ok: true, summary: attempt.summary });
        } else if (attempt.error === 'rejected by user') {
          task.status = 'skipped';
          this.pushEvent(run, { kind: 'task_done', taskId: task.id, ok: false, summary: 'rejected by user' });
        } else if (attempt.retryable && task.attempts < task.maxAttempts) {
          task.status = 'pending';
          task.error = attempt.error;
          this.pushEvent(run, {
            kind: 'log',
            level: 'warn',
            message: `Task "${task.title}" failed (attempt ${task.attempts}/${task.maxAttempts}): ${attempt.error} — retrying`,
          });
          i--; // re-run same task on next iteration
        } else {
          task.status = 'failed';
          task.error = attempt.error;
          this.pushEvent(run, { kind: 'task_done', taskId: task.id, ok: false, summary: attempt.error ?? 'failed' });
        }
        await this.persist(run);
      }

      // ---- Phase 4: finalize ----
      run = await this.deps.repo.getRun(userId, runId);
      if (!run?.plan) return;
      const failed = run.plan.tasks.filter((t) => t.status === 'failed');
      const completed = run.plan.tasks.filter((t) => t.status === 'completed');

      run.currentTaskId = undefined;
      if (failed.length > 0 && completed.length === 0) {
        run.status = 'failed';
        run.error = `All tasks failed (${failed.length})`;
      } else if (failed.length > 0) {
        run.status = 'completed';
        run.error = `${failed.length} task(s) failed; partial deliverables available`;
      } else {
        run.status = 'completed';
      }

      const deliverables = new Set<string>();
      for (const log of run.logs) {
        const m = log.outputSummary.match(/to ((?:outputs|site|reports?)\/[\w./-]+\.?\w*)/);
        if (m) deliverables.add(m[1]!);
        const m2 = log.outputSummary.match(/(?:Report written to|Created) ([\w./-]+)/);
        if (m2) deliverables.add(m2[1]!);
      }
      run.deliverables = [...deliverables];

      this.pushEvent(run, { kind: 'done', status: run.status, deliverables: run.deliverables });
      this.pushEvent(run, { kind: 'usage', usage: run.usage });
      await this.persist(run);
    } catch (err) {
      const run = await this.deps.repo.getRun(userId, runId);
      if (run) {
        run.status = 'failed';
        run.error = (err as Error).message;
        this.pushEvent(run, { kind: 'log', level: 'error', message: run.error });
        this.pushEvent(run, { kind: 'done', status: 'failed' });
        await this.persist(run);
      }
    } finally {
      ctrl.running = false;
    }
  }

  /** Wait until every gated task id has an approval decision (or stop). */
  private async waitForApprovals(runId: string, taskIds: string[], signal: AbortSignal): Promise<Map<string, boolean>> {
    const ctrl = this.ctrlOf(runId);
    const result = new Map<string, boolean>();
    while (!ctrl.stopped && !signal.aborted) {
      let all = true;
      for (const id of taskIds) {
        let decision = ctrl.approvals.get(id);
        if (decision === undefined) {
          // durable fallback (e.g. after restart or approve from another tab)
          const fresh = await this.deps.repo.getRunById(runId);
          const t = fresh?.plan?.tasks.find((x) => x.id === id);
          if (t?.approved !== undefined) {
            decision = t.approved;
            ctrl.approvals.set(id, decision);
          }
        }
        if (decision === undefined) all = false;
        else result.set(id, decision);
      }
      if (all) break;
      await sleep(400);
    }
    return result;
  }

  // ---------- planning ----------

  private heuristicPlan(run: AgentRun): AgentPlan {
    const objective = run.objective.trim();
    const lower = objective.toLowerCase();
    const tasks: Omit<AgentTask, 'id'>[] = [];

    tasks.push({
      title: 'Analyze objective',
      detail: `Break down and scope the objective: "${objective.slice(0, 200)}"`,
      status: 'pending',
      attempts: 0,
      maxAttempts: 2,
      requiresApproval: false,
    });

    if (/\b(research|find|compare|sources|investigate)\b/.test(lower)) {
      tasks.push({
        title: 'Gather web sources',
        detail: 'Fetch and extract relevant reference material.',
        tool: 'web.fetch',
        status: 'pending',
        attempts: 0,
        maxAttempts: 3,
        requiresApproval: false,
      });
    }
    if (/\b(build|website|page|site|landing)\b/.test(lower)) {
      tasks.push({
        title: 'Build website',
        detail: 'Generate the static site into the workspace.',
        tool: 'website.build',
        status: 'pending',
        attempts: 0,
        maxAttempts: 2,
        requiresApproval: false,
      });
    }
    if (/\b(code|script|program|implement|run|test)\b/.test(lower)) {
      tasks.push({
        title: 'Write and run code',
        detail: 'Create the script in the workspace and execute it.',
        tool: 'code.run',
        status: 'pending',
        attempts: 0,
        maxAttempts: 2,
        requiresApproval: true,
      });
    }
    if (/\b(github|pull request|pr|repo)\b/.test(lower)) {
      tasks.push({
        title: 'GitHub operation',
        detail: 'Read repository info (approval required for write ops).',
        tool: 'github.read',
        status: 'pending',
        attempts: 0,
        maxAttempts: 2,
        requiresApproval: false,
      });
    }

    tasks.push({
      title: 'Produce deliverable',
      detail: 'Write the primary output file into the workspace.',
      tool: 'file.write',
      status: 'pending',
      attempts: 0,
      maxAttempts: 3,
      requiresApproval: false,
    });
    tasks.push({
      title: 'Generate final report',
      detail: 'Summarize results into a markdown report artifact.',
      tool: 'report.generate',
      status: 'pending',
      attempts: 0,
      maxAttempts: 2,
      requiresApproval: false,
    });

    return {
      objective,
      provider: run.provider,
      model: run.model,
      rationale: 'Heuristic plan (LLM planner unavailable or returned invalid JSON).',
      tasks: tasks.map((t) => ({ ...t, id: randomUUID() }) as AgentTask),
    };
  }

  private async plan(run: AgentRun, signal: AbortSignal): Promise<AgentPlan> {
    const prompt = [
      {
        id: 'sys',
        role: 'system' as const,
        content:
          'You are an autonomous agent planner. Given an objective, produce JSON: ' +
          '{"objective": string, "rationale": string, "tasks": [{"title": string, "detail": string, ' +
          '"tool": "web.fetch"|"file.write"|"code.run"|"report.generate"|"website.build"|"github.read"|null, ' +
          '"requiresApproval": boolean}]}. 3-6 tasks. Only JSON, no prose.',
        createdAt: '',
      },
      { id: 'user', role: 'user' as const, content: `Objective: ${run.objective}`, createdAt: '' },
    ];

    try {
      const res = await this.deps.router.complete({
        messages: prompt,
        taskKind: 'reasoning',
        json: true,
        temperature: 0.2,
        maxTokens: 2000,
        signal,
      });
      run.usage.inputTokens += res.inputTokens;
      run.usage.outputTokens += res.outputTokens;

      const parsed = JSON.parse(extractJson(res.text)) as {
        objective?: string;
        rationale?: string;
        tasks: { title: string; detail: string; tool?: string | null; requiresApproval?: boolean }[];
      };
      if (!Array.isArray(parsed.tasks) || parsed.tasks.length === 0) throw new Error('empty plan');

      const allowedTools = new Set(this.deps.registry.list().map((t) => t.name));
      const tasks: AgentTask[] = parsed.tasks.slice(0, 8).map((t) => ({
        id: randomUUID(),
        title: String(t.title ?? 'Task').slice(0, 200),
        detail: String(t.detail ?? '').slice(0, 1000),
        tool: t.tool && allowedTools.has(t.tool) ? t.tool : undefined,
        status: 'pending',
        attempts: 0,
        maxAttempts: 2,
        requiresApproval: Boolean(t.requiresApproval),
      }));

      return {
        objective: run.objective,
        tasks,
        provider: run.provider,
        model: run.model,
        rationale: String(parsed.rationale ?? '').slice(0, 1000) || undefined,
      };
    } catch {
      return this.heuristicPlan(run);
    }
  }

  // ---------- task execution ----------

  private async runTask(
    run: AgentRun,
    task: AgentTask,
    settings: UserSettings,
    autonomy: 'supervised' | 'semi' | 'full',
    signal: AbortSignal,
  ): Promise<{ ok: boolean; summary: string; error?: string; retryable: boolean }> {
    const ctrl = this.ctrlOf(run.id);

    // Approval gate for dangerous-flagged tasks (supervised / semi)
    if (task.requiresApproval && task.approved === undefined && autonomy !== 'full') {
      run.status = 'awaiting_approval';
      this.pushEvent(run, { kind: 'status', status: 'awaiting_approval', message: `Approval needed: ${task.title}` });
      await this.persist(run);

      const decided = await this.waitForApprovals(run.id, [task.id], signal);
      const decision = decided.get(task.id) ?? ctrl.approvals.get(task.id);
      if (ctrl.stopped || signal.aborted) return { ok: false, summary: '', error: 'stopped', retryable: false };
      if (decision === false) {
        task.approved = false;
        return { ok: false, summary: '', error: 'rejected by user', retryable: false };
      }
      task.approved = true;
      run.status = 'running';
      await this.persist(run);
    }

    // Pick a tool
    const toolName = task.tool ?? (await this.pickTool(task));
    if (!toolName) {
      return this.textTask(run, task, signal);
    }

    const input = this.buildToolInput(run, task, toolName);

    // Fast, non-retryable failure when a task lacks a required URL
    if (toolName === 'web.fetch' && !input.url) {
      return {
        ok: false,
        summary: '',
        error: 'No URL in task — web.fetch requires an explicit http(s) URL in the task detail',
        retryable: false,
      };
    }

    const ctx = this.deps.makeToolContext({
      runId: run.id,
      taskId: task.id,
      userId: run.userId,
      settings,
      signal,
      logSink: (log) => {
        run.logs.push(log);
        this.pushEvent(run, { kind: 'tool', log });
      },
    });

    const result = await this.deps.registry.execute(ctx, toolName, input, {
      approved: task.approved === true || autonomy === 'full',
    });

    if (result.error?.startsWith('APPROVAL_REQUIRED')) {
      task.requiresApproval = true;
      await this.persist(run);
      return { ok: false, summary: '', error: result.error, retryable: false };
    }

    const summary = result.ok ? `${toolName}: ${result.output.slice(0, 400)}` : `${toolName} failed: ${result.error}`;
    const err = result.error ?? '';
    // Deterministic failures (permissions, validation, limits) are not worth
    // retrying; transient ones (network, timeout, exit codes) are.
    const deterministic =
      err.includes('Permission denied') ||
      err.includes('APPROVAL_REQUIRED') ||
      err.includes('Invalid input') ||
      err.includes('Call limit') ||
      err.includes('Unknown tool');
    return {
      ok: result.ok,
      summary,
      error: result.error,
      retryable: !result.ok && !deterministic,
    };
  }

  private async pickTool(task: AgentTask): Promise<string | undefined> {
    // Score the title first; for the detail, strip quoted spans — details
    // often quote the whole objective, which would otherwise cause false
    // matches (e.g. "Research …" inside the objective selecting web.fetch).
    const match = (text: string): string | undefined => {
      if (/\b(web|url|fetch|research|source|http)\b/.test(text)) return 'web.fetch';
      if (/\b(report|summary|summarize)\b/.test(text)) return 'report.generate';
      if (/\b(website|site|page|html)\b/.test(text)) return 'website.build';
      if (/\b(github|repository|pr)\b/.test(text)) return 'github.read';
      if (/\b(code|script|run|execute|test)\b/.test(text)) return 'code.run';
      if (/\b(write|create|save|file)\b/.test(text)) return 'file.write';
      if (/\b(read|list|inspect)\b/.test(text)) return 'file.list';
      return undefined;
    };
    const detail = task.detail.replace(/"[^"]*"/g, ' ').replace(/'[^']*'/g, ' ');
    return match(task.title.toLowerCase()) ?? match(detail.toLowerCase());
  }

  private buildToolInput(run: AgentRun, task: AgentTask, toolName: string): Record<string, unknown> {
    switch (toolName) {
      case 'file.write':
        return {
          path: `outputs/${slug(task.title)}.md`,
          content: `# ${task.title}\n\n${task.detail}\n\nObjective: ${run.objective}\n\n${task.result ?? ''}\n`,
        };
      case 'report.generate':
        return {
          title: `${run.objective.slice(0, 120)} — ${task.title}`,
          body: buildReportBody(run, task),
          filename: run.plan?.tasks.some((t) => t.tool === 'report.generate' && t.id !== task.id)
            ? `${slug(task.title)}.md`
            : 'final-report.md',
        };
      case 'website.build':
        return {
          title: run.objective.slice(0, 120),
          content: `<p>${escapeHtml(task.detail)}</p>\n<div class="card"><h2>${escapeHtml(task.title)}</h2><p>Generated for objective: ${escapeHtml(run.objective)}</p></div>`,
        };
      case 'code.run':
        return { code: defaultScriptFor(task, run), language: 'node' };
      case 'web.fetch': {
        const url = task.detail.match(/https?:\/\/\S+/)?.[0] ?? run.objective.match(/https?:\/\/\S+/)?.[0];
        return url ? { url } : {};
      }
      case 'github.read': {
        const repoName = `${run.objective} ${task.detail}`.match(/[\w.-]+\/[\w.-]+/)?.[0];
        return repoName ? { repo: repoName, kind: 'repo' } : { repo: 'vercel/next.js', kind: 'repo' };
      }
      case 'file.list':
        return {};
      default:
        return {};
    }
  }

  private async textTask(
    run: AgentRun,
    task: AgentTask,
    signal: AbortSignal,
  ): Promise<{ ok: boolean; summary: string; error?: string; retryable: boolean }> {
    try {
      const res = await this.deps.router.complete({
        messages: [
          {
            id: 'sys',
            role: 'system',
            content: 'You are an agent sub-task executor. Answer concisely and completely.',
            createdAt: '',
          },
          { id: 'u', role: 'user', content: `Objective: ${run.objective}\nTask: ${task.title} — ${task.detail}`, createdAt: '' },
        ],
        taskKind: 'reasoning',
        signal,
        maxTokens: 1500,
      });
      run.usage.inputTokens += res.inputTokens;
      run.usage.outputTokens += res.outputTokens;
      return { ok: true, summary: res.text.slice(0, 500), retryable: false };
    } catch (err) {
      return { ok: false, summary: '', error: (err as Error).message, retryable: true };
    }
  }

  // ---------- controls ----------

  async control(userId: string, runId: string, action: RunControlAction): Promise<AgentRun> {
    const run = await this.deps.repo.getRun(userId, runId);
    if (!run) throw new Error('run not found');
    const ctrl = this.ctrlOf(runId);
    const settings = await this.deps.repo.getSettings(userId);

    switch (action) {
      case 'start': {
        if (!ACTIVE_STATUSES.has(run.status)) {
          // restart from scratch on terminal states
          run.status = 'queued';
          run.plan = undefined;
          run.error = undefined;
          run.events = [];
          run.checkpointSeq = 0;
          await this.persist(run);
        }
        ctrl.stopped = false;
        ctrl.paused = false;
        ctrl.abort = new AbortController();
        void this.execute(userId, runId, settings, settings.autonomy);
        break;
      }
      case 'pause':
        ctrl.paused = true;
        break;
      case 'resume':
        ctrl.paused = false;
        if (run.status === 'paused') {
          run.status = 'running';
          this.pushEvent(run, { kind: 'status', status: 'running', message: 'Resumed' });
          await this.persist(run);
        }
        break;
      case 'stop':
        ctrl.stopped = true;
        ctrl.abort.abort();
        if (ACTIVE_STATUSES.has(run.status)) {
          run.status = 'cancelled';
          this.pushEvent(run, { kind: 'status', status: 'cancelled', message: 'Stopped by user' });
          await this.persist(run);
        }
        break;
      case 'retry': {
        if (run.plan) {
          for (const t of run.plan.tasks) {
            if (t.status === 'failed') {
              t.status = 'pending';
              t.attempts = 0;
              t.error = undefined;
            }
          }
        }
        run.error = undefined;
        run.status = 'queued';
        ctrl.stopped = false;
        ctrl.paused = false;
        ctrl.abort = new AbortController();
        await this.persist(run);
        void this.execute(userId, runId, settings, settings.autonomy);
        break;
      }
      case 'approve':
      case 'reject': {
        if (!run.plan) throw new Error('no plan yet');
        const approve = action === 'approve';
        for (const t of run.plan.tasks) {
          if (t.requiresApproval && t.approved === undefined) {
            t.approved = approve;
            ctrl.approvals.set(t.id, approve);
          }
        }
        if (run.status === 'awaiting_approval' && approve) run.status = 'running';
        if (!approve && ACTIVE_STATUSES.has(run.status)) {
          run.status = 'cancelled';
          this.pushEvent(run, { kind: 'status', status: 'cancelled', message: 'Approval rejected' });
        }
        await this.persist(run);
        break;
      }
    }
    return (await this.deps.repo.getRun(userId, runId))!;
  }

  /** Resume runs that were active when the process died (restart recovery). */
  async recoverActiveRuns(): Promise<number> {
    let recovered = 0;
    const runs = await this.deps.repo.listRuns('*');
    for (const run of runs) {
      if (run.status === 'running' || run.status === 'planning' || run.status === 'awaiting_approval') {
        const settings = await this.deps.repo.getSettings(run.userId);
        run.status = 'queued'; // re-enter loop; completed tasks are skipped
        await this.deps.repo.saveRun(run);
        void this.execute(run.userId, run.id, settings, settings.autonomy);
        recovered++;
      }
    }
    return recovered;
  }
}

// ---------- helpers ----------

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function extractJson(text: string): string {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced) return fenced[1]!;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) return text.slice(start, end + 1);
  return text;
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'output';
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function buildReportBody(run: AgentRun, task: AgentTask): string {
  const lines = [
    `## Objective`,
    run.objective,
    ``,
    `## Task`,
    `**${task.title}** — ${task.detail}`,
    ``,
    `## Progress`,
    ...(run.plan?.tasks.map((t) => `- [${t.status === 'completed' ? 'x' : ' '}] ${t.title} (${t.status})`) ?? []),
    ``,
    `## Tool executions`,
    ...(run.logs.length
      ? run.logs.map((l) => `- \`${l.tool}\` ${l.ok ? '✅' : '❌'} ${l.outputSummary.slice(0, 160)}`)
      : ['- (none)']),
    ``,
    `## Usage`,
    `- input tokens: ${run.usage.inputTokens}, output tokens: ${run.usage.outputTokens}`,
    `- provider: ${run.provider}${run.model ? ` / ${run.model}` : ''}`,
  ];
  return lines.join('\n');
}

function defaultScriptFor(task: AgentTask, run: AgentRun): string {
  return `// ${task.title}\n// Objective: ${run.objective.replace(/\n/g, ' ').slice(0, 200)}\nconsole.log('Task:', ${JSON.stringify(task.title)});\nconsole.log('Detail:', ${JSON.stringify(task.detail.slice(0, 300))});\nconsole.log('Completed at', new Date().toISOString());\n`;
}
