/** Agent Workspace: run creation, live dashboard, plan checklist, controls, logs, files. */
import { useEffect, useState } from 'react';
import {
  Play,
  Pause,
  Square,
  RotateCcw,
  ThumbsUp,
  ThumbsDown,
  CheckCircle2,
  Circle,
  Loader2,
  AlertTriangle,
  Wrench,
  FileText,
  Download,
  ExternalLink,
  Bot,
  ChevronRight,
} from 'lucide-react';
import { cn, formatTokens, formatRelative } from '../lib/utils';
import { useAgent } from '../store/agent';
import { useApp } from '../store/app';
import { Badge, Button, Spinner } from './ui';
import type { AgentRun, RunStatus } from '@nexus/shared-types';

const STATUS_TONE: Record<RunStatus, 'neutral' | 'accent' | 'ok' | 'warn' | 'err'> = {
  queued: 'neutral',
  planning: 'accent',
  awaiting_approval: 'warn',
  running: 'accent',
  paused: 'warn',
  verifying: 'accent',
  completed: 'ok',
  failed: 'err',
  cancelled: 'neutral',
};

const ACTIVE: RunStatus[] = ['queued', 'planning', 'running', 'awaiting_approval', 'verifying', 'paused'];

export function AgentWorkspace() {
  const { runs, activeRun, startRun, openRun, closeRun, control, starting, loadRuns, files, loadFiles } = useAgent();
  const { config, toast } = useApp();
  const [objective, setObjective] = useState('');
  const [tab, setTab] = useState<'plan' | 'logs' | 'files'>('plan');
  const [previewPath, setPreviewPath] = useState<string | null>(null);

  useEffect(() => {
    void loadRuns();
    const t = setInterval(() => void loadRuns(), 8000); // list refresh; live detail comes via SSE
    return () => clearInterval(t);
  }, [loadRuns]);

  const run = activeRun;

  const submit = async () => {
    if (!objective.trim()) return;
    try {
      await startRun(objective);
      setObjective('');
      setTab('plan');
    } catch (err) {
      toast('error', (err as Error).message);
    }
  };

  const doControl = async (action: Parameters<typeof control>[0]) => {
    try {
      await control(action);
    } catch (err) {
      toast('error', (err as Error).message);
    }
  };

  return (
    <div className="flex h-full flex-col lg:flex-row">
      {/* run list */}
      <aside className="flex max-h-44 flex-col border-b border-nexus-border bg-nexus-panel lg:max-h-none lg:w-72 lg:border-b-0 lg:border-r">
        <div className="px-4 py-3 text-[13px] font-semibold">Agent Runs</div>
        <div className="flex gap-2 overflow-x-auto px-3 pb-2 lg:flex-col lg:overflow-x-visible lg:overflow-y-auto">
          {runs.length === 0 && <div className="px-1 py-2 text-[13px] text-nexus-muted">No runs yet</div>}
          {runs.map((r) => (
            <button
              key={r.id}
              onClick={() => void openRun(r.id)}
              className={cn(
                'min-w-[220px] shrink-0 rounded-lg border px-3 py-2.5 text-left transition-colors lg:min-w-0',
                run?.id === r.id ? 'border-nexus-accent/40 bg-nexus-card' : 'border-nexus-border bg-transparent hover:bg-nexus-card/60',
              )}
            >
              <div className="mb-1 flex items-center justify-between gap-2">
                <Badge tone={STATUS_TONE[r.status]}>{r.status.replace('_', ' ')}</Badge>
                <span className="text-[10px] text-nexus-muted">{formatRelative(r.updatedAt)}</span>
              </div>
              <div className="line-clamp-2 text-[13px] leading-snug">{r.objective}</div>
            </button>
          ))}
        </div>
      </aside>

      {/* detail */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {!run ? (
          <div className="flex flex-1 flex-col items-center justify-center px-6">
            <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-nexus-accent/20 to-nexus-accent2/20 border border-nexus-accent/30">
              <Bot size={26} className="text-nexus-accent" />
            </div>
            <h2 className="mb-1 text-lg font-semibold">Autonomous Agent Mode</h2>
            <p className="mb-6 max-w-md text-center text-sm text-nexus-muted">
              Give the agent an objective. It will plan subtasks, select tools, execute them, verify results, and
              checkpoint progress — every update below comes from real backend state.
            </p>
            <div className="w-full max-w-lg">
              <textarea
                className="h-24 w-full resize-none rounded-xl border border-nexus-border bg-nexus-panel px-4 py-3 text-sm outline-none placeholder:text-nexus-muted focus:border-nexus-accent/50"
                placeholder="e.g. Build a landing page for a coffee brand, run a demo script, and generate a final report"
                value={objective}
                onChange={(e) => setObjective(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit();
                }}
              />
              <div className="mt-2 flex items-center justify-between">
                <span className="text-[11px] text-nexus-muted">⌘/Ctrl+Enter to start</span>
                <Button onClick={() => void submit()} disabled={!objective.trim() || starting}>
                  {starting ? <Spinner size={14} /> : <Play size={14} />} Start Run
                </Button>
              </div>
              {config && !config.providers.nvidia.configured && !config.providers.groq.configured && (
                <p className="mt-3 rounded-lg border border-nexus-warn/30 bg-nexus-warn/10 px-3 py-2 text-[12px] text-nexus-warn">
                  No API keys configured — runs use the clearly-labelled mock planner/provider. Add NVIDIA_API_KEY /
                  GROQ_API_KEY in .env for real Nemotron &amp; Groq execution.
                </p>
              )}
            </div>
          </div>
        ) : (
          <>
            {/* header */}
            <div className="border-b border-nexus-border px-4 py-3 lg:px-6">
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <Badge tone={STATUS_TONE[run.status]}>{run.status.replace('_', ' ')}</Badge>
                <Badge tone={run.provider === 'mock' ? 'warn' : 'accent'}>
                  {run.provider === 'mock' ? 'Mock (dev)' : run.provider}
                  {run.model ? ` · ${run.model}` : ''}
                </Badge>
                <span className="text-[11px] text-nexus-muted">
                  ↑{formatTokens(run.usage.inputTokens)} ↓{formatTokens(run.usage.outputTokens)} tokens
                </span>
                <div className="flex-1" />
                <button className="text-nexus-muted hover:text-nexus-text lg:hidden" onClick={closeRun}>
                  ← Runs
                </button>
                <button className="hidden text-nexus-muted hover:text-nexus-text lg:block" onClick={closeRun}>
                  ← Back
                </button>
              </div>
              <h2 className="text-[15px] font-medium leading-snug">{run.objective}</h2>

              {/* controls */}
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {run.status === 'queued' && (
                  <Button size="sm" variant="secondary" onClick={() => void doControl('start')}>
                    <Play size={13} /> Start
                  </Button>
                )}
                {(run.status === 'running' || run.status === 'planning') && (
                  <Button size="sm" variant="secondary" onClick={() => void doControl('pause')}>
                    <Pause size={13} /> Pause
                  </Button>
                )}
                {run.status === 'paused' && (
                  <Button size="sm" variant="secondary" onClick={() => void doControl('resume')}>
                    <Play size={13} /> Resume
                  </Button>
                )}
                {ACTIVE.includes(run.status) && (
                  <Button size="sm" variant="danger" onClick={() => void doControl('stop')}>
                    <Square size={13} /> Stop
                  </Button>
                )}
                {(run.status === 'failed' || run.status === 'cancelled' || run.status === 'completed') && (
                  <Button size="sm" variant="secondary" onClick={() => void doControl('retry')}>
                    <RotateCcw size={13} /> Retry
                  </Button>
                )}
                {run.status === 'awaiting_approval' && (
                  <>
                    <Button size="sm" variant="success" onClick={() => void doControl('approve')}>
                      <ThumbsUp size={13} /> Approve
                    </Button>
                    <Button size="sm" variant="danger" onClick={() => void doControl('reject')}>
                      <ThumbsDown size={13} /> Reject
                    </Button>
                  </>
                )}
                <a href={useAgent.getState().files.length >= 0 ? `/api/agent/runs/${run.id}/download` : '#'} download>
                  <Button size="sm" variant="ghost">
                    <Download size={13} /> ZIP
                  </Button>
                </a>
              </div>

              {run.error && (
                <div className="mt-2 flex items-center gap-1.5 rounded-md border border-nexus-warn/40 bg-nexus-warn/10 px-2.5 py-1.5 text-[12px] text-nexus-warn">
                  <AlertTriangle size={13} /> {run.error}
                </div>
              )}
            </div>

            {/* tabs */}
            <div className="flex border-b border-nexus-border px-4 lg:px-6">
              {(['plan', 'logs', 'files'] as const).map((t) => (
                <button
                  key={t}
                  onClick={() => setTab(t)}
                  className={cn(
                    'border-b-2 px-3 py-2 text-[13px] font-medium capitalize transition-colors',
                    tab === t ? 'border-nexus-accent text-nexus-text' : 'border-transparent text-nexus-muted hover:text-nexus-text',
                  )}
                >
                  {t === 'plan' ? 'Plan & Tasks' : t === 'logs' ? 'Tool Logs' : 'Files'}
                </button>
              ))}
            </div>

            {/* body */}
            <div className="flex-1 overflow-y-auto px-4 py-4 lg:px-6">
              {tab === 'plan' && <PlanPanel run={run} />}
              {tab === 'logs' && <LogsPanel run={run} />}
              {tab === 'files' && (
                <FilesPanel
                  run={run}
                  files={files}
                  onPreview={(p) => {
                    setPreviewPath(p);
                    void loadFiles(run.id);
                  }}
                  previewPath={previewPath}
                  onClosePreview={() => setPreviewPath(null)}
                />
              )}
            </div>
          </>
        )}
      </main>
    </div>
  );
}

function PlanPanel({ run }: { run: AgentRun }) {
  const plan = run.plan;
  if (!plan) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-nexus-muted">
        <Loader2 size={14} className="animate-spin" /> {run.status === 'planning' ? 'Planning objective…' : 'No plan yet'}
      </div>
    );
  }
  const done = plan.tasks.filter((t) => t.status === 'completed').length;

  return (
    <div className="mx-auto max-w-2xl">
      <div className="mb-3 flex items-center justify-between">
        <span className="text-[13px] font-medium">
          Execution plan · {done}/{plan.tasks.length} completed
        </span>
        <div className="h-1.5 w-40 overflow-hidden rounded-full bg-nexus-border">
          <div
            className="h-full rounded-full bg-gradient-to-r from-nexus-accent to-nexus-accent2 transition-all"
            style={{ width: `${plan.tasks.length ? (done / plan.tasks.length) * 100 : 0}%` }}
          />
        </div>
      </div>

      {plan.rationale && (
        <p className="mb-4 rounded-lg border border-nexus-border bg-nexus-card px-3 py-2 text-[12px] text-nexus-muted">
          {plan.rationale}
        </p>
      )}

      <ol className="flex flex-col gap-2">
        {plan.tasks.map((t, i) => (
          <li
            key={t.id}
            className={cn(
              'flex gap-3 rounded-lg border px-3.5 py-3 transition-colors',
              t.status === 'running'
                ? 'border-nexus-accent/50 bg-nexus-accent/5'
                : t.status === 'failed'
                  ? 'border-nexus-err/40 bg-nexus-err/5'
                  : 'border-nexus-border bg-nexus-panel',
            )}
          >
            <div className="pt-0.5">
              {t.status === 'completed' && <CheckCircle2 size={16} className="text-nexus-ok" />}
              {t.status === 'running' && <Loader2 size={16} className="animate-spin text-nexus-accent" />}
              {t.status === 'pending' && <Circle size={16} className="text-nexus-border" />}
              {t.status === 'failed' && <AlertTriangle size={16} className="text-nexus-err" />}
              {t.status === 'skipped' && <Circle size={16} className="text-nexus-muted" />}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[13px] font-medium">
                  {i + 1}. {t.title}
                </span>
                {t.tool && (
                  <Badge tone="neutral">
                    <Wrench size={10} /> {t.tool}
                  </Badge>
                )}
                {t.requiresApproval && t.approved === undefined && <Badge tone="warn">approval needed</Badge>}
                {t.attempts > 1 && <Badge tone="neutral">attempt {t.attempts}/{t.maxAttempts}</Badge>}
              </div>
              <p className="mt-0.5 text-[12px] leading-relaxed text-nexus-muted">{t.detail}</p>
              {t.result && <p className="mt-1.5 rounded bg-nexus-card px-2 py-1.5 text-[12px] text-nexus-muted">{t.result}</p>}
              {t.error && <p className="mt-1.5 text-[12px] text-nexus-err">{t.error}</p>}
            </div>
            <ChevronRight size={14} className="mt-1 shrink-0 text-nexus-muted/40" />
          </li>
        ))}
      </ol>
    </div>
  );
}

function LogsPanel({ run }: { run: AgentRun }) {
  if (run.logs.length === 0) {
    return <div className="py-8 text-center text-sm text-nexus-muted">No tool executions yet</div>;
  }
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-2">
      {[...run.logs].reverse().map((l) => (
        <div key={l.id} className="rounded-lg border border-nexus-border bg-nexus-panel px-3.5 py-2.5">
          <div className="mb-1 flex flex-wrap items-center gap-2 text-[12px]">
            <Badge tone={l.ok ? 'ok' : 'err'}>
              <Wrench size={10} /> {l.tool}
            </Badge>
            <span className="text-nexus-muted">{l.durationMs}ms</span>
            <span className="text-nexus-muted">{formatRelative(l.startedAt)}</span>
          </div>
          <div className="font-mono text-[12px] text-nexus-muted">→ {l.inputSummary}</div>
          <div className={cn('mt-1 whitespace-pre-wrap font-mono text-[12px]', l.ok ? 'text-nexus-text/90' : 'text-nexus-err')}>
            {l.outputSummary}
          </div>
        </div>
      ))}
    </div>
  );
}

function FilesPanel({
  run,
  files,
  onPreview,
  previewPath,
  onClosePreview,
}: {
  run: AgentRun;
  files: { path: string; type: string; size?: number }[];
  onPreview: (p: string) => void;
  previewPath: string | null;
  onClosePreview: () => void;
}) {
  const [content, setContent] = useState<string | null>(null);

  useEffect(() => {
    setContent(null);
  }, [previewPath]);

  if (previewPath) {
    const isHtml = previewPath.endsWith('.html');
    return (
      <div className="mx-auto max-w-3xl">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[13px] font-medium">{previewPath}</span>
          <div className="flex gap-2">
            {isHtml && (
              <a href={`/api/agent/runs/${run.id}/preview/${previewPath}`} target="_blank" rel="noreferrer">
                <Button size="sm" variant="ghost">
                  <ExternalLink size={13} /> Open
                </Button>
              </a>
            )}
            <Button size="sm" variant="ghost" onClick={onClosePreview}>
              ← Files
            </Button>
          </div>
        </div>
        {isHtml ? (
          <iframe
            title="preview"
            src={`/api/agent/runs/${run.id}/preview/${previewPath}`}
            className="h-[480px] w-full rounded-lg border border-nexus-border bg-white"
          />
        ) : content === null ? (
          <div className="flex items-center gap-2 py-6 text-sm text-nexus-muted">
            <Spinner size={14} /> Loading…
          </div>
        ) : (
          <pre className="max-h-[480px] overflow-auto rounded-lg border border-nexus-border bg-[#0e1119] p-4 font-mono text-[12px]">
            {content}
          </pre>
        )}
      </div>
    );
  }

  if (files.length === 0) {
    return <div className="py-8 text-center text-sm text-nexus-muted">Workspace is empty — artifacts appear as tasks complete</div>;
  }

  return (
    <div className="mx-auto max-w-2xl">
      <div className="mb-2 text-[13px] text-nexus-muted">{files.length} file(s) in run workspace</div>
      <ul className="flex flex-col gap-1">
        {files.map((f) => (
          <li key={f.path}>
            <button
              className="flex w-full items-center gap-2 rounded-lg border border-nexus-border bg-nexus-panel px-3.5 py-2.5 text-left text-[13px] transition-colors hover:border-nexus-accent/40"
              onClick={() => {
                if (f.type === 'file') onPreview(f.path);
              }}
            >
              {f.type === 'dir' ? (
                <span className="text-nexus-warn">📁</span>
              ) : (
                <FileText size={14} className="text-nexus-accent" />
              )}
              <span className="flex-1 truncate font-mono">{f.path}</span>
              {f.size !== undefined && <span className="text-[11px] text-nexus-muted">{f.size}B</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
