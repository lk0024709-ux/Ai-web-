/** Composer: multiline input, send/stop, attachments, model selector, agent toggle, voice input. */
import { useRef, useState, useEffect } from 'react';
import { Send, Square, Paperclip, Mic, MicOff, ChevronDown, Bot, Check } from 'lucide-react';
import { cn } from '../lib/utils';
import { useChat } from '../store/chat';
import { useApp } from '../store/app';
import { Badge } from './ui';

export function Composer({ agentMode, onToggleAgent }: { agentMode: boolean; onToggleAgent: (v: boolean) => void }) {
  const { send, sending, stop } = useChat();
  const { models, selectedModel, selectModel, config } = useApp();
  const [text, setText] = useState('');
  const [modelOpen, setModelOpen] = useState(false);
  const [listening, setListening] = useState(false);
  const [attached, setAttached] = useState<{ name: string; content: string } | null>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const recognitionRef = useRef<{ start: () => void; stop: () => void } | null>(null);

  useEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 192)}px`;
  }, [text]);

  // close model dropdown on outside click
  useEffect(() => {
    if (!modelOpen) return;
    const close = () => setModelOpen(false);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [modelOpen]);

  const submit = async () => {
    if (!text.trim() && !attached) return;
    const content = text;
    const file = attached;
    setText('');
    setAttached(null);
    await send(content || `Analyze the attached file: ${file!.name}`, file ? { file } : undefined);
  };

  const toggleVoice = () => {
    type SpeechRec = {
      lang: string;
      interimResults: boolean;
      start: () => void;
      stop: () => void;
      onresult: (e: { results: { [i: number]: { [j: number]: { transcript: string } } } }) => void;
      onend: () => void;
      onerror: () => void;
    };
    const W = window as unknown as {
      webkitSpeechRecognition?: new () => SpeechRec;
      SpeechRecognition?: new () => SpeechRec;
    };
    const Rec = W.SpeechRecognition ?? W.webkitSpeechRecognition;
    if (!Rec) {
      alert('Voice input is not supported in this browser.');
      return;
    }
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }
    const rec = new Rec();
    rec.lang = 'en-US';
    rec.interimResults = false;
    rec.onresult = (e) => {
      const t = e.results[0][0].transcript;
      setText((prev) => (prev ? `${prev} ${t}` : t));
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recognitionRef.current = rec;
    rec.start();
    setListening(true);
  };

  const onFile = async (f: File | null) => {
    if (!f) return;
    if (f.size > 2_000_000) {
      alert('Max attachment size is 2 MB.');
      return;
    }
    const content = await f.text();
    setAttached({ name: f.name, content });
  };

  const providerBadge = selectedModel
    ? selectedModel.provider === 'mock'
      ? 'Mock (dev)'
      : selectedModel.provider === 'nvidia'
        ? 'Nemotron'
        : 'Groq'
    : 'Auto';

  return (
    <div className="border-t border-nexus-border bg-nexus-bg/80 px-4 pb-4 pt-2 backdrop-blur">
      <div className="mx-auto max-w-3xl">
        {attached && (
          <div className="mb-2 inline-flex items-center gap-2 rounded-lg border border-nexus-border bg-nexus-card px-3 py-1.5 text-[12px]">
            <Paperclip size={12} /> {attached.name}
            <button className="text-nexus-muted hover:text-nexus-err" onClick={() => setAttached(null)}>
              ×
            </button>
          </div>
        )}

        <div className="rounded-xl border border-nexus-border bg-nexus-panel transition-colors focus-within:border-nexus-accent/50">
          <textarea
            ref={taRef}
            className="composer px-4 pt-3"
            rows={1}
            placeholder={agentMode ? 'Describe the objective for the autonomous agent…' : 'Message NEXUS AI…'}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void submit();
              }
            }}
          />

          <div className="flex items-center gap-1.5 px-2.5 pb-2.5 pt-1">
            {/* attach */}
            <input
              ref={fileRef}
              type="file"
              className="hidden"
              accept=".txt,.md,.json,.csv,.js,.ts,.tsx,.py,.html,.css,.log,.xml,.yml,.yaml,image/*"
              onChange={(e) => void onFile(e.target.files?.[0] ?? null)}
            />
            <button
              className="rounded-md p-1.5 text-nexus-muted transition-colors hover:bg-nexus-card hover:text-nexus-text"
              onClick={() => fileRef.current?.click()}
              title="Attach file"
              aria-label="Attach file"
            >
              <Paperclip size={16} />
            </button>

            {/* voice */}
            <button
              className={cn(
                'rounded-md p-1.5 transition-colors hover:bg-nexus-card',
                listening ? 'text-nexus-err' : 'text-nexus-muted hover:text-nexus-text',
              )}
              onClick={toggleVoice}
              title={listening ? 'Stop listening' : 'Voice input'}
              aria-label="Voice input"
            >
              {listening ? <MicOff size={16} className="animate-pulse" /> : <Mic size={16} />}
            </button>

            {/* agent toggle */}
            <button
              onClick={() => onToggleAgent(!agentMode)}
              className={cn(
                'flex items-center gap-1.5 rounded-md px-2 py-1.5 text-[12px] font-medium transition-colors',
                agentMode ? 'bg-nexus-accent/15 text-nexus-accent border border-nexus-accent/40' : 'text-nexus-muted hover:bg-nexus-card hover:text-nexus-text border border-transparent',
              )}
              title="Toggle Agent Mode"
            >
              <Bot size={14} /> Agent Mode
              <span className={cn('h-1.5 w-1.5 rounded-full', agentMode ? 'bg-nexus-accent animate-pulse' : 'bg-nexus-border')} />
            </button>

            <div className="flex-1" />

            {/* model selector */}
            <div className="relative" onClick={(e) => e.stopPropagation()}>
              <button
                className="flex items-center gap-1 rounded-md border border-nexus-border bg-nexus-card px-2 py-1.5 text-[12px] text-nexus-muted transition-colors hover:text-nexus-text"
                onClick={() => setModelOpen((v) => !v)}
              >
                <Badge tone={providerBadge === 'Mock (dev)' ? 'warn' : 'accent'}>{providerBadge}</Badge>
                <span className="max-w-[120px] truncate">{selectedModel?.id || 'auto-route'}</span>
                <ChevronDown size={12} />
              </button>
              {modelOpen && (
                <div className="absolute bottom-10 right-0 z-30 w-72 overflow-hidden rounded-lg border border-nexus-border bg-nexus-panel shadow-xl animate-slide-up">
                  <div className="border-b border-nexus-border px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-nexus-muted">
                    Models
                  </div>
                  <div className="max-h-64 overflow-y-auto">
                    {models.length === 0 && (
                      <div className="px-3 py-3 text-[13px] text-nexus-muted">No models available — check API health.</div>
                    )}
                    {models.map((m) => (
                      <button
                        key={`${m.provider}:${m.id}`}
                        className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] hover:bg-nexus-card"
                        onClick={() => {
                          selectModel({ provider: m.provider, id: m.id });
                          setModelOpen(false);
                        }}
                      >
                        <span className="flex-1 truncate">{m.label}</span>
                        {selectedModel?.id === m.id && <Check size={13} className="text-nexus-accent" />}
                      </button>
                    ))}
                  </div>
                  <div className="border-t border-nexus-border px-3 py-2 text-[11px] text-nexus-muted">
                    Unset = automatic task-based routing
                    {config && !config.providers.nvidia.configured && !config.providers.groq.configured
                      ? ' · running in labelled mock mode'
                      : ''}
                  </div>
                </div>
              )}
            </div>

            {/* send / stop */}
            {sending ? (
              <button
                className="flex h-8 w-8 items-center justify-center rounded-lg bg-nexus-err/20 text-nexus-err transition-colors hover:bg-nexus-err/30"
                onClick={stop}
                title="Stop generation"
                aria-label="Stop generation"
              >
                <Square size={14} fill="currentColor" />
              </button>
            ) : (
              <button
                className={cn(
                  'flex h-8 w-8 items-center justify-center rounded-lg transition-colors',
                  text.trim() || attached
                    ? 'bg-nexus-accent text-[#0b0d12] hover:bg-nexus-accent/90'
                    : 'bg-nexus-card text-nexus-muted',
                )}
                onClick={() => void submit()}
                disabled={!text.trim() && !attached}
                title="Send"
                aria-label="Send"
              >
                <Send size={14} />
              </button>
            )}
          </div>
        </div>

        <p className="mt-1.5 text-center text-[11px] text-nexus-muted/70">
          Enter to send · Shift+Enter for newline · AI responses may contain errors
        </p>
      </div>
    </div>
  );
}
