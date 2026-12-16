/** App shell: sidebar + active view + toasts. */
import { useEffect } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { CheckCircle2, Info, AlertTriangle, X } from 'lucide-react';
import { Sidebar } from './components/Sidebar';
import { Composer } from './components/Composer';
import { MessageList, EmptyState } from './components/MessageList';
import { AgentWorkspace } from './components/AgentWorkspace';
import { SettingsPage } from './components/Settings';
import { useApp } from './store/app';
import { useChat } from './store/chat';
import { cn } from './lib/utils';

export default function App() {
  const { view, setView, config, loadConfig, loadSettings, loadModels, toasts, dismissToast } = useApp();
  const { messages, sending } = useChat();

  useEffect(() => {
    void loadConfig();
    void loadSettings();
    void loadModels();
    const t = setInterval(() => void loadConfig(), 30_000);
    return () => clearInterval(t);
  }, [loadConfig, loadSettings, loadModels]);

  return (
    <div className="flex h-full overflow-hidden">
      <Sidebar />

      <div className="flex min-w-0 flex-1 flex-col">
        {view === 'chat' && (
          <>
            {/* mobile top bar */}
            <header className="flex items-center justify-between px-4 pt-3 lg:hidden">
              <span className="pl-10 text-[13px] font-medium text-nexus-muted">Chat</span>
              <ProviderPills config={config} />
            </header>

            {messages.length === 0 ? (
              <>
                <div className="hidden justify-end px-6 pt-4 lg:flex">
                  <ProviderPills config={config} />
                </div>
                <EmptyState />
              </>
            ) : (
              <MessageList messages={messages} />
            )}

            <Composer
              agentMode={false}
              onToggleAgent={(v) => {
                if (v) setView('agent');
              }}
            />
          </>
        )}

        {view === 'agent' && <AgentWorkspace />}
        {view === 'settings' && <SettingsPage />}
      </div>

      {/* toasts */}
      <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex flex-col gap-2">
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.div
              key={t.id}
              initial={{ opacity: 0, y: 8, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8 }}
              className={cn(
                'pointer-events-auto flex max-w-sm items-start gap-2 rounded-lg border px-3.5 py-2.5 text-[13px] shadow-xl backdrop-blur',
                t.kind === 'error'
                  ? 'border-nexus-err/40 bg-[#2a1518] text-nexus-err'
                  : t.kind === 'success'
                    ? 'border-nexus-ok/40 bg-[#12241a] text-nexus-ok'
                    : 'border-nexus-border bg-nexus-panel text-nexus-text',
              )}
            >
              {t.kind === 'error' ? <AlertTriangle size={15} className="mt-0.5 shrink-0" /> : t.kind === 'success' ? <CheckCircle2 size={15} className="mt-0.5 shrink-0" /> : <Info size={15} className="mt-0.5 shrink-0" />}
              <span className="flex-1">{t.text}</span>
              <button onClick={() => dismissToast(t.id)} className="opacity-60 hover:opacity-100" aria-label="Dismiss">
                <X size={13} />
              </button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>

      {/* generation dimmer keeps composer reachable */}
      {sending && view === 'chat' && <div className="pointer-events-none fixed inset-x-0 bottom-0 h-24 bg-gradient-to-t from-nexus-bg/80 to-transparent" />}
    </div>
  );
}

function ProviderPills({ config }: { config: { providers: { nvidia: { configured: boolean; healthy: boolean }; groq: { configured: boolean; healthy: boolean }; mock: { enabled: boolean } } } | null }) {
  if (!config) return null;
  const { nvidia, groq, mock } = config.providers;
  return (
    <div className="flex gap-1.5">
      {nvidia.configured && (
        <span className={cn('rounded-md border px-1.5 py-0.5 text-[10px] font-medium', nvidia.healthy ? 'border-nexus-ok/40 bg-nexus-ok/10 text-nexus-ok' : 'border-nexus-warn/40 bg-nexus-warn/10 text-nexus-warn')}>
          Nemotron
        </span>
      )}
      {groq.configured && (
        <span className={cn('rounded-md border px-1.5 py-0.5 text-[10px] font-medium', groq.healthy ? 'border-nexus-ok/40 bg-nexus-ok/10 text-nexus-ok' : 'border-nexus-warn/40 bg-nexus-warn/10 text-nexus-warn')}>
          Groq
        </span>
      )}
      {mock.enabled && (
        <span className="rounded-md border border-nexus-warn/40 bg-nexus-warn/10 px-1.5 py-0.5 text-[10px] font-medium text-nexus-warn">
          Mock (dev)
        </span>
      )}
    </div>
  );
}
