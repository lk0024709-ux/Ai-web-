/** Sidebar: new chat, search, history, navigation. Mobile: slide-in drawer. */
import { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Plus,
  Search,
  MessageSquare,
  Bot,
  Settings,
  Trash2,
  Sparkles,
  Menu,
  X,
} from 'lucide-react';
import { cn } from '../lib/utils';
import { formatRelative } from '../lib/utils';
import { useApp, type View } from '../store/app';
import { useChat } from '../store/chat';
import { Badge, Button } from './ui';

const NAV: { view: View; label: string; icon: typeof MessageSquare }[] = [
  { view: 'chat', label: 'Chat', icon: MessageSquare },
  { view: 'agent', label: 'Agent Workspace', icon: Bot },
  { view: 'settings', label: 'Settings', icon: Settings },
];

export function Sidebar() {
  const { view, setView, sidebarOpen, toggleSidebar, config } = useApp();
  const { conversations, activeId, openConversation, newChat, removeConversation, loadConversations } = useChat();
  const [query, setQuery] = useState('');

  useEffect(() => {
    void loadConversations();
  }, [loadConversations]);

  const filtered = conversations.filter((c) => c.title.toLowerCase().includes(query.toLowerCase()));

  const body = (
    <div className="flex h-full w-72 flex-col border-r border-nexus-border bg-nexus-panel">
      {/* brand */}
      <div className="flex items-center justify-between px-4 py-4">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-nexus-accent to-nexus-accent2">
            <Sparkles size={15} className="text-[#0b0d12]" />
          </div>
          <span className="text-[15px] font-semibold tracking-tight">NEXUS AI</span>
        </div>
        <button className="lg:hidden text-nexus-muted hover:text-nexus-text" onClick={() => toggleSidebar(false)} aria-label="Close menu">
          <X size={18} />
        </button>
      </div>

      {/* new chat */}
      <div className="px-3 pb-2">
        <Button className="w-full" onClick={newChat}>
          <Plus size={15} /> New Chat
        </Button>
      </div>

      {/* search */}
      <div className="relative px-3 pb-2">
        <Search size={14} className="absolute left-6 top-1/2 -translate-y-1/2 text-nexus-muted" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search conversations"
          className="h-8 w-full rounded-lg border border-nexus-border bg-nexus-card pl-8 pr-3 text-[13px] outline-none placeholder:text-nexus-muted focus:border-nexus-accent/50"
        />
      </div>

      {/* nav */}
      <nav className="flex flex-col gap-0.5 px-2 py-1">
        {NAV.map(({ view: v, label, icon: Icon }) => (
          <button
            key={v}
            onClick={() => setView(v)}
            className={cn(
              'flex items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] font-medium transition-colors',
              view === v ? 'bg-nexus-card text-nexus-text' : 'text-nexus-muted hover:bg-nexus-card/60 hover:text-nexus-text',
            )}
          >
            <Icon size={15} /> {label}
          </button>
        ))}
      </nav>

      {/* history */}
      <div className="mt-2 flex-1 overflow-y-auto px-2 pb-3">
        <div className="px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-nexus-muted">History</div>
        {filtered.length === 0 && (
          <div className="px-3 py-2 text-[13px] text-nexus-muted/70">No conversations yet</div>
        )}
        <div className="flex flex-col gap-0.5">
          {filtered.map((c) => (
            <div
              key={c.id}
              className={cn(
                'group flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-[13px] transition-colors',
                activeId === c.id ? 'bg-nexus-card text-nexus-text' : 'text-nexus-muted hover:bg-nexus-card/60 hover:text-nexus-text',
              )}
              onClick={() => void openConversation(c.id)}
            >
              <MessageSquare size={13} className="shrink-0 opacity-60" />
              <span className="flex-1 truncate">{c.title}</span>
              <span className="text-[10px] opacity-50 group-hover:hidden">{formatRelative(c.updatedAt)}</span>
              <button
                className="hidden group-hover:block text-nexus-muted hover:text-nexus-err"
                aria-label="Delete conversation"
                onClick={(e) => {
                  e.stopPropagation();
                  void removeConversation(c.id);
                }}
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* provider status footer */}
      <div className="border-t border-nexus-border px-4 py-3">
        <div className="flex flex-wrap gap-1.5">
          {config?.providers.nvidia.configured ? (
            <Badge tone={config.providers.nvidia.healthy ? 'ok' : 'warn'}>Nemotron {config.providers.nvidia.healthy ? '●' : '○'}</Badge>
          ) : null}
          {config?.providers.groq.configured ? (
            <Badge tone={config.providers.groq.healthy ? 'ok' : 'warn'}>Groq {config.providers.groq.healthy ? '●' : '○'}</Badge>
          ) : null}
          {config?.providers.mock.enabled ? <Badge tone="warn">Mock (dev)</Badge> : null}
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* desktop */}
      <div className="hidden lg:block">{body}</div>

      {/* mobile trigger */}
      <button
        className="fixed left-3 top-3 z-40 rounded-lg border border-nexus-border bg-nexus-panel p-2 text-nexus-text lg:hidden"
        onClick={() => toggleSidebar(true)}
        aria-label="Open menu"
      >
        <Menu size={18} />
      </button>

      <AnimatePresence>
        {sidebarOpen && (
          <>
            <motion.div
              className="fixed inset-0 z-40 bg-black/50 lg:hidden"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => toggleSidebar(false)}
            />
            <motion.div
              className="fixed inset-y-0 left-0 z-40 lg:hidden"
              initial={{ x: -288 }}
              animate={{ x: 0 }}
              exit={{ x: -288 }}
              transition={{ type: 'tween', duration: 0.2 }}
            >
              {body}
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </>
  );
}
