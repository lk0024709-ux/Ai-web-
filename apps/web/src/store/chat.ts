/** Chat store: conversations, streaming, regenerate, stop. */
import { create } from 'zustand';
import type { StreamChunk, UnifiedMessage, Conversation } from '@nexus/shared-types';
import { api, streamChat } from '../services/api';
import { useApp } from './app';

export interface UiMessage extends UnifiedMessage {
  streaming?: boolean;
  providerSwitch?: { from: string; to: string; reason: string; materialChange: boolean };
  error?: string;
}

interface ChatState {
  conversations: Conversation[];
  activeId?: string;
  messages: UiMessage[];
  sending: boolean;
  abort: AbortController | null;
  loadConversations: () => Promise<void>;
  openConversation: (id: string) => Promise<void>;
  newChat: () => void;
  send: (content: string, opts?: { file?: { name: string; content: string } }) => Promise<void>;
  regenerate: () => Promise<void>;
  stop: () => void;
  removeConversation: (id: string) => Promise<void>;
  renameConversation: (id: string, title: string) => Promise<void>;
}

export const useChat = create<ChatState>((set, get) => ({
  conversations: [],
  activeId: undefined,
  messages: [],
  sending: false,
  abort: null,

  loadConversations: async () => {
    const { conversations } = await api.conversations();
    set({ conversations });
  },

  openConversation: async (id) => {
    if (get().sending) get().stop();
    const { conversation, messages } = await api.conversation(id);
    set({ activeId: conversation.id, messages, sending: false });
    useApp.getState().setView('chat');
  },

  newChat: () => {
    if (get().sending) get().stop();
    set({ activeId: undefined, messages: [] });
    useApp.getState().setView('chat');
  },

  send: async (content, opts) => {
    const state = get();
    if (state.sending || !content.trim()) return;

    let text = content.trim();
    if (opts?.file) {
      text += `\n\n---\nAttached file: **${opts.file.name}**\n\`\`\`\n${opts.file.content.slice(0, 8000)}\n\`\`\``;
    }

    const userMsg: UiMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: text,
      createdAt: new Date().toISOString(),
    };
    const assistantMsg: UiMessage = {
      id: `a-${Date.now()}`,
      role: 'assistant',
      content: '',
      createdAt: new Date().toISOString(),
      streaming: true,
    };

    const history = [...state.messages, userMsg];
    set({ messages: [...history, assistantMsg], sending: true });

    const app = useApp.getState();
    const controller = new AbortController();
    set({ abort: controller });

    const patchAssistant = (patch: Partial<UiMessage>) => {
      set((s) => ({
        messages: s.messages.map((m) => (m.id === assistantMsg.id ? { ...m, ...patch } : m)),
      }));
    };

    try {
      let firstDelta = true;
      await streamChat(
        {
          conversationId: state.activeId,
          messages: history.map((m) => ({ role: m.role, content: m.content })),
          provider: app.selectedModel?.provider as 'nvidia' | 'groq' | 'mock' | undefined,
          model: app.selectedModel?.id,
          taskKind: 'conversation',
        },
        {
          signal: controller.signal,
          onEvent: (ev) => {
            if ((ev as { type: string }).type === 'conversation') {
              const cid = (ev as { conversationId: string }).conversationId;
              set({ activeId: cid });
              void get().loadConversations();
              return;
            }
            const chunk = ev as StreamChunk;
            if (chunk.type === 'delta') {
              if (firstDelta) {
                firstDelta = false;
                patchAssistant({ content: chunk.text, error: undefined });
              } else {
                set((s) => ({
                  messages: s.messages.map((m) =>
                    m.id === assistantMsg.id ? { ...m, content: m.content + chunk.text } : m,
                  ),
                }));
              }
            } else if (chunk.type === 'provider_switch') {
              patchAssistant({
                providerSwitch: { from: chunk.from, to: chunk.to, reason: chunk.reason, materialChange: chunk.materialChange },
              });
              app.toast('info', `Provider switched: ${chunk.from} → ${chunk.to} (${chunk.reason})`);
            } else if (chunk.type === 'error') {
              patchAssistant({ error: `${chunk.code}: ${chunk.message}` });
            } else if (chunk.type === 'usage') {
              /* totals come from /api/usage */
            }
          },
        },
      );
      patchAssistant({ streaming: false });
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        patchAssistant({ streaming: false });
      } else {
        patchAssistant({ streaming: false, error: (err as Error).message });
      }
    } finally {
      set({ sending: false, abort: null });
      void get().loadConversations();
    }
  },

  regenerate: async () => {
    const state = get();
    // drop trailing assistant message and resend from history
    const msgs = [...state.messages];
    while (msgs.length > 0 && msgs[msgs.length - 1]!.role === 'assistant') msgs.pop();
    const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
    if (!lastUser) return;
    set({ messages: msgs });
    await get().send(lastUser.content.replace(/\n\n---\nAttached file[\s\S]*$/, ''));
  },

  stop: () => {
    get().abort?.abort();
    set({ sending: false, abort: null });
    set((s) => ({
      messages: s.messages.map((m) => (m.streaming ? { ...m, streaming: false } : m)),
    }));
  },

  removeConversation: async (id) => {
    await api.deleteConversation(id);
    if (get().activeId === id) set({ activeId: undefined, messages: [] });
    await get().loadConversations();
  },

  renameConversation: async (id, title) => {
    await api.renameConversation(id, title);
    await get().loadConversations();
  },
}));
