/** Message list: markdown rendering, code copy, provider-switch notices. */
import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import { Bot, User, Copy, Check, RefreshCw, AlertTriangle, ArrowLeftRight, Download } from 'lucide-react';
import { cn } from '../lib/utils';
import type { UiMessage } from '../store/chat';
import { useChat } from '../store/chat';
import { Button } from './ui';

function CodeBlock({ children, className }: { children?: React.ReactNode; className?: string }) {
  const [copied, setCopied] = useState(false);
  const code = String(children ?? '').replace(/\n$/, '');
  const lang = className?.replace('language-', '') ?? '';
  return (
    <div className="group relative">
      <div className="flex items-center justify-between border-b border-nexus-border bg-[#0e1119] px-3 py-1.5 text-[11px] text-nexus-muted">
        <span>{lang || 'code'}</span>
        <button
          className="flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100"
          onClick={async () => {
            await navigator.clipboard.writeText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <Check size={12} className="text-nexus-ok" /> : <Copy size={12} />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className={cn('!m-0 !rounded-t-none border-t-0', className)}>
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function MessageList({ messages }: { messages: UiMessage[] }) {
  const { regenerate, sending } = useChat();
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [userScrolled, setUserScrolled] = useState(false);

  useEffect(() => {
    if (!userScrolled) bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, userScrolled]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    setUserScrolled(!atBottom);
  };

  if (messages.length === 0) return null;

  return (
    <div ref={scrollRef} onScroll={onScroll} className="flex-1 overflow-y-auto px-4 pt-4 pb-6">
      <div className="mx-auto flex max-w-3xl flex-col gap-5">
        {messages.map((m) => (
          <MessageBubble key={m.id} m={m} />
        ))}

        {/* actions after last exchange */}
        {!sending && messages.length > 0 && messages[messages.length - 1]!.role === 'assistant' && (
          <div className="flex items-center gap-2 pl-1">
            <Button variant="ghost" size="sm" onClick={() => void regenerate()}>
              <RefreshCw size={13} /> Regenerate
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                const blob = new Blob(
                  [messages.map((m) => `**${m.role}**:\n\n${m.content}\n`).join('\n---\n\n')],
                  { type: 'text/markdown' },
                );
                const a = document.createElement('a');
                a.href = URL.createObjectURL(blob);
                a.download = 'conversation.md';
                a.click();
              }}
            >
              <Download size={13} /> Export
            </Button>
          </div>
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}

function MessageBubble({ m }: { m: UiMessage }) {
  const isUser = m.role === 'user';
  return (
    <div className={cn('flex gap-3 animate-fade-in', isUser && 'flex-row-reverse')}>
      <div
        className={cn(
          'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border',
          isUser ? 'border-nexus-border bg-nexus-card' : 'border-nexus-accent/30 bg-nexus-accent/10 text-nexus-accent',
        )}
      >
        {isUser ? <User size={14} /> : <Bot size={14} />}
      </div>

      <div className={cn('min-w-0 max-w-[calc(100%-44px)]', isUser && 'flex flex-col items-end')}>
        {m.providerSwitch && (
          <div
            className={cn(
              'mb-1.5 flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px]',
              m.providerSwitch.materialChange
                ? 'border-nexus-warn/40 bg-nexus-warn/10 text-nexus-warn'
                : 'border-nexus-border bg-nexus-card text-nexus-muted',
            )}
          >
            <ArrowLeftRight size={11} />
            Provider switched: {m.providerSwitch.from} → {m.providerSwitch.to} — {m.providerSwitch.reason}
            {m.providerSwitch.materialChange && ' (capabilities may differ)'}
          </div>
        )}

        <div
          className={cn(
            'rounded-xl px-4 py-2.5',
            isUser
              ? 'max-w-xl whitespace-pre-wrap break-words bg-nexus-accent/12 border border-nexus-accent/25 text-[15px]'
              : 'w-full',
          )}
        >
          {isUser ? (
            m.content
          ) : (
            <div className="nexus-md">
              <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]} components={{ pre: CodeBlock }}>
                {m.content || (m.streaming ? '' : '')}
              </ReactMarkdown>
              {m.streaming && !m.content && (
                <span className="inline-flex gap-1">
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-nexus-accent [animation-delay:0ms]" />
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-nexus-accent [animation-delay:150ms]" />
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-nexus-accent [animation-delay:300ms]" />
                </span>
              )}
              {m.streaming && m.content && (
                <span className="ml-0.5 inline-block h-4 w-[7px] animate-pulse bg-nexus-accent align-middle" />
              )}
            </div>
          )}
        </div>

        {m.error && (
          <div className="mt-1.5 flex items-center gap-1.5 rounded-md border border-nexus-err/40 bg-nexus-err/10 px-2.5 py-1.5 text-[12px] text-nexus-err">
            <AlertTriangle size={13} /> {m.error}
          </div>
        )}
      </div>
    </div>
  );
}

export function EmptyState() {
  const { send } = useChat();
  const suggestions = [
    'Explain quantum computing like I’m five',
    'Draft a launch plan for a developer tool',
    'Write a Python script to rename files in bulk',
    'Summarize the pros and cons of microservices',
  ];
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-6 pb-24">
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-nexus-accent to-nexus-accent2">
        <Bot size={22} className="text-[#0b0d12]" />
      </div>
      <h1 className="mb-1 text-xl font-semibold tracking-tight">What can I help you build?</h1>
      <p className="mb-6 max-w-md text-center text-sm text-nexus-muted">
        Chat with Nemotron &amp; Groq models, or flip on Agent Mode for autonomous task execution.
      </p>
      <div className="grid w-full max-w-lg gap-2 sm:grid-cols-2">
        {suggestions.map((s) => (
          <button
            key={s}
            onClick={() => void send(s)}
            className="rounded-xl border border-nexus-border bg-nexus-panel px-3.5 py-3 text-left text-[13px] text-nexus-muted transition-all hover:border-nexus-accent/40 hover:text-nexus-text"
          >
            {s}
          </button>
        ))}
      </div>
    </div>
  );
}
