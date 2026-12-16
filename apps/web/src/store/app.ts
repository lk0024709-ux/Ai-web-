/** Global app store (zustand): view routing, config, settings, toasts. */
import { create } from 'zustand';
import type { ProviderStatusResponse, UserSettings } from '@nexus/shared-types';
import { DEFAULT_SETTINGS } from '@nexus/shared-types';
import { api } from '../services/api';

export type View = 'chat' | 'agent' | 'settings';

interface Toast {
  id: number;
  kind: 'info' | 'success' | 'error';
  text: string;
}

interface AppState {
  view: View;
  sidebarOpen: boolean;
  config: { providers: ProviderStatusResponse; authMode: string } | null;
  settings: UserSettings;
  models: { id: string; provider: string; label: string; capabilities: string[] }[];
  selectedModel?: { provider: string; id: string };
  toasts: Toast[];
  setView: (v: View) => void;
  toggleSidebar: (open?: boolean) => void;
  loadConfig: () => Promise<void>;
  loadSettings: () => Promise<void>;
  saveSettings: (s: UserSettings) => Promise<void>;
  loadModels: () => Promise<void>;
  selectModel: (m: { provider: string; id: string }) => void;
  toast: (kind: Toast['kind'], text: string) => void;
  dismissToast: (id: number) => void;
}

let toastId = 0;

export const useApp = create<AppState>((set, get) => ({
  view: 'chat',
  sidebarOpen: false,
  config: null,
  settings: { ...DEFAULT_SETTINGS },
  models: [],
  selectedModel: undefined,
  toasts: [],

  setView: (view) => set({ view, sidebarOpen: false }),
  toggleSidebar: (open) => set((s) => ({ sidebarOpen: open ?? !s.sidebarOpen })),

  loadConfig: async () => {
    try {
      const config = await api.config();
      set({ config });
    } catch {
      /* server not up yet — retried by caller */
    }
  },

  loadSettings: async () => {
    try {
      const { settings } = await api.settings();
      set({ settings });
      applyTheme(settings.theme);
    } catch {
      /* keep defaults */
    }
  },

  saveSettings: async (settings) => {
    await api.saveSettings(settings);
    set({ settings });
    applyTheme(settings.theme);
    get().toast('success', 'Settings saved');
  },

  loadModels: async () => {
    try {
      const { models } = await api.models();
      set({ models });
      const sel = get().selectedModel;
      if (!sel && models.length > 0) {
        set({ selectedModel: { provider: models[0]!.provider, id: models[0]!.id } });
      }
    } catch {
      /* ignore */
    }
  },

  selectModel: (m) => set({ selectedModel: m }),

  toast: (kind, text) => {
    const id = ++toastId;
    set((s) => ({ toasts: [...s.toasts, { id, kind, text }] }));
    setTimeout(() => get().dismissToast(id), kind === 'error' ? 6000 : 3500);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

function applyTheme(theme: UserSettings['theme']) {
  const el = document.documentElement;
  if (theme === 'light') {
    el.classList.add('light');
    el.classList.remove('dark');
  } else if (theme === 'dark') {
    el.classList.add('dark');
    el.classList.remove('light');
  } else {
    const prefersLight = window.matchMedia('(prefers-color-scheme: light)').matches;
    el.classList.toggle('light', prefersLight);
    el.classList.toggle('dark', !prefersLight);
  }
}
