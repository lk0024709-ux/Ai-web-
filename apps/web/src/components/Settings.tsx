/** Settings: providers, routing, autonomy, tools, theme, memory, usage. */
import { useEffect, useState } from 'react';
import { Shield, Cpu, Palette, Brain, BarChart3, KeyRound, Trash2 } from 'lucide-react';
import type { UserSettings, Permission } from '@nexus/shared-types';
import { useApp } from '../store/app';
import { api } from '../services/api';
import { Badge, Button, Switch } from './ui';
import { formatTokens, cn } from '../lib/utils';

export function SettingsPage() {
  const { settings, saveSettings, config, loadConfig } = useApp();
  const [draft, setDraft] = useState<UserSettings>(settings);
  const [usage, setUsage] = useState<{ totals: { input: number; output: number; byProvider: Record<string, { input: number; output: number }> } } | null>(null);
  const [memories, setMemories] = useState<{ id: string; kind: string; title: string; content: string; createdAt: string }[]>([]);
  const [tools, setTools] = useState<{ name: string; description: string; dangerous: boolean }[]>([]);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  useEffect(() => {
    void loadConfig();
    api.usage().then(setUsage).catch(() => undefined);
    api.memories().then((r) => setMemories(r.memories)).catch(() => undefined);
    api.tools().then((r) => setTools(r.tools)).catch(() => undefined);
  }, [loadConfig]);

  const set = <K extends keyof UserSettings>(k: K, v: UserSettings[K]) => setDraft((d) => ({ ...d, [k]: v }));

  const permLabels: Record<Permission, string> = {
    'fs:read': 'Read files in run workspace',
    'fs:write': 'Write files in run workspace',
    exec: 'Execute scripts (sandboxed, approval-gated)',
    net: 'Network access (web fetch, GitHub read)',
    github: 'GitHub write operations (PRs — approval-gated)',
  };

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto max-w-2xl px-4 py-6 lg:px-6">
        <h1 className="mb-1 text-lg font-semibold">Settings</h1>
        <p className="mb-6 text-sm text-nexus-muted">Configure providers, autonomy, tools, and preferences.</p>

        {/* Providers */}
        <Section icon={<Cpu size={15} />} title="AI Providers">
          <div className="mb-3 flex flex-wrap gap-2">
            {config ? (
              <>
                <Badge tone={config.providers.nvidia.configured ? (config.providers.nvidia.healthy ? 'ok' : 'warn') : 'neutral'}>
                  Nemotron: {config.providers.nvidia.configured ? (config.providers.nvidia.healthy ? 'connected' : 'unhealthy') : 'not configured'}
                </Badge>
                <Badge tone={config.providers.groq.configured ? (config.providers.groq.healthy ? 'ok' : 'warn') : 'neutral'}>
                  Groq: {config.providers.groq.configured ? (config.providers.groq.healthy ? 'connected' : 'unhealthy') : 'not configured'}
                </Badge>
                {config.providers.mock.enabled && <Badge tone="warn">Mock (dev)</Badge>}
              </>
            ) : (
              <Spinner2 />
            )}
          </div>
          <p className="mb-3 rounded-lg border border-nexus-border bg-nexus-card px-3 py-2 text-[12px] text-nexus-muted">
            API keys live <strong>only on the server</strong> (.env → NVIDIA_API_KEY / GROQ_API_KEY). They are never sent
            to the browser. Verify model ids with <code className="text-nexus-accent">npm run verify:providers</code>.
          </p>
          <Row label="Primary provider">
            <select
              className="input"
              value={draft.primaryProvider}
              onChange={(e) => set('primaryProvider', e.target.value as UserSettings['primaryProvider'])}
            >
              <option value="nvidia">NVIDIA Nemotron (reasoning)</option>
              <option value="groq">Groq (fast)</option>
              <option value="mock">Mock (dev)</option>
            </select>
          </Row>
          <Row label="Fallback provider">
            <select
              className="input"
              value={draft.fallbackProvider}
              onChange={(e) => set('fallbackProvider', e.target.value as UserSettings['fallbackProvider'])}
            >
              <option value="groq">Groq</option>
              <option value="nvidia">NVIDIA Nemotron</option>
              <option value="mock">Mock (dev)</option>
            </select>
          </Row>
        </Section>

        {/* Autonomy */}
        <Section icon={<Shield size={15} />} title="Agent Autonomy">
          <div className="grid gap-2">
            {(
              [
                ['supervised', 'Supervised', 'Every dangerous tool needs explicit approval'],
                ['semi', 'Semi-autonomous', 'Approval for exec & GitHub; routine tools run freely'],
                ['full', 'Fully autonomous', 'All permitted tools run without prompts (still permission-gated)'],
              ] as const
            ).map(([id, label, desc]) => (
              <button
                key={id}
                onClick={() => set('autonomy', id)}
                className={cn(
                  'rounded-lg border px-3.5 py-3 text-left transition-colors',
                  draft.autonomy === id ? 'border-nexus-accent/50 bg-nexus-accent/5' : 'border-nexus-border hover:border-nexus-accent/30',
                )}
              >
                <div className="text-[13px] font-medium">{label}</div>
                <div className="text-[12px] text-nexus-muted">{desc}</div>
              </button>
            ))}
          </div>
        </Section>

        {/* Tool permissions */}
        <Section icon={<KeyRound size={15} />} title="Tool Permissions">
          {(Object.keys(permLabels) as Permission[]).map((p) => (
            <Row key={p} label={permLabels[p]}>
              <Switch
                checked={draft.toolPermissions[p]}
                onChange={(v) => set('toolPermissions', { ...draft.toolPermissions, [p]: v })}
                label={permLabels[p]}
              />
            </Row>
          ))}
          <div className="mt-2 text-[11px] text-nexus-muted">
            Dangerous tools (code execution, GitHub writes) always require approval in supervised mode regardless of these
            toggles.
          </div>
        </Section>

        {/* Registry */}
        <Section icon={<Cpu size={15} />} title="Tool Registry">
          <div className="flex flex-col gap-1.5">
            {tools.length === 0 && <span className="text-[13px] text-nexus-muted">Loading…</span>}
            {tools.map((t) => (
              <div key={t.name} className="flex items-start gap-2 rounded-lg border border-nexus-border bg-nexus-card px-3 py-2">
                <code className="text-[12px] text-nexus-accent">{t.name}</code>
                {t.dangerous && <Badge tone="warn">approval</Badge>}
                <span className="flex-1 text-[12px] text-nexus-muted">{t.description}</span>
              </div>
            ))}
          </div>
        </Section>

        {/* Theme */}
        <Section icon={<Palette size={15} />} title="Appearance">
          <div className="flex gap-2">
            {(['dark', 'light', 'system'] as const).map((t) => (
              <button
                key={t}
                onClick={() => set('theme', t)}
                className={cn(
                  'rounded-lg border px-4 py-2 text-[13px] capitalize',
                  draft.theme === t ? 'border-nexus-accent/50 bg-nexus-accent/10 text-nexus-text' : 'border-nexus-border text-nexus-muted',
                )}
              >
                {t}
              </button>
            ))}
          </div>
        </Section>

        {/* Memory */}
        <Section icon={<Brain size={15} />} title="Memory">
          <Row label="Enable persistent memory">
            <Switch checked={draft.memoryEnabled} onChange={(v) => set('memoryEnabled', v)} label="memory" />
          </Row>
          <div className="mt-2">
            <div className="mb-1.5 text-[12px] font-medium text-nexus-muted">Stored memories ({memories.length})</div>
            <div className="flex flex-col gap-1.5">
              {memories.length === 0 && <span className="text-[13px] text-nexus-muted/70">No memories stored yet</span>}
              {memories.slice(0, 8).map((m) => (
                <div key={m.id} className="flex items-center gap-2 rounded-lg border border-nexus-border bg-nexus-card px-3 py-2 text-[12px]">
                  <Badge tone="neutral">{m.kind}</Badge>
                  <span className="flex-1 truncate">{m.title}</span>
                  <button
                    className="text-nexus-muted hover:text-nexus-err"
                    aria-label="Delete memory"
                    onClick={async () => {
                      await api.deleteMemory(m.id);
                      setMemories((xs) => xs.filter((x) => x.id !== m.id));
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </Section>

        {/* Usage */}
        <Section icon={<BarChart3 size={15} />} title="Usage Statistics">
          {usage ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Stat label="Input tokens" value={formatTokens(usage.totals.input)} />
              <Stat label="Output tokens" value={formatTokens(usage.totals.output)} />
              {Object.entries(usage.totals.byProvider).map(([k, v]) => (
                <Stat key={k} label={k} value={`↑${formatTokens(v.input)} ↓${formatTokens(v.output)}`} />
              ))}
            </div>
          ) : (
            <span className="text-[13px] text-nexus-muted">Loading…</span>
          )}
        </Section>

        <div className="sticky bottom-4 mt-6 flex justify-end">
          <Button onClick={() => void saveSettings(draft)}>Save settings</Button>
        </div>
      </div>
    </div>
  );
}

function Section({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <section className="mb-5 rounded-xl border border-nexus-border bg-nexus-panel p-4">
      <h2 className="mb-3 flex items-center gap-2 text-[13px] font-semibold uppercase tracking-wider text-nexus-muted">
        {icon} {title}
      </h2>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <span className="text-[13px]">{label}</span>
      <div className="shrink-0 [&_.input]:input">{children}</div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-nexus-border bg-nexus-card px-3 py-2.5">
      <div className="text-[11px] uppercase tracking-wide text-nexus-muted">{label}</div>
      <div className="text-lg font-semibold">{value}</div>
    </div>
  );
}

function Spinner2() {
  return <span className="text-[12px] text-nexus-muted">checking…</span>;
}
