/** Agent workspace store: runs, live SSE updates, controls. */
import { create } from 'zustand';
import type { AgentRun, RunControlAction } from '@nexus/shared-types';
import { api, subscribeRun } from '../services/api';
import { useApp } from './app';

interface AgentState {
  runs: AgentRun[];
  activeRun?: AgentRun;
  loading: boolean;
  starting: boolean;
  unsubscribe?: () => void;
  files: { path: string; type: string; size?: number }[];
  loadRuns: () => Promise<void>;
  startRun: (objective: string) => Promise<void>;
  openRun: (id: string) => Promise<void>;
  closeRun: () => void;
  control: (action: RunControlAction) => Promise<void>;
  loadFiles: (id: string) => Promise<void>;
}

export const useAgent = create<AgentState>((set, get) => ({
  runs: [],
  activeRun: undefined,
  loading: false,
  starting: false,
  files: [],

  loadRuns: async () => {
    set({ loading: true });
    try {
      const { runs } = await api.runs();
      set({ runs });
    } finally {
      set({ loading: false });
    }
  },

  startRun: async (objective) => {
    if (!objective.trim() || get().starting) return;
    set({ starting: true });
    try {
      const { run } = await api.createRun(objective.trim());
      set((s) => ({ runs: [run, ...s.runs] }));
      await get().openRun(run.id);
      useApp.getState().toast('success', 'Agent run started');
    } finally {
      set({ starting: false });
    }
  },

  openRun: async (id) => {
    get().unsubscribe?.();
    const { run } = await api.run(id);
    set({ activeRun: run });
    useApp.getState().setView('agent');

    const unsub = subscribeRun(id, {
      onSnapshot: (fresh) => {
        // ignore stale snapshots (lower checkpoint seq)
        const cur = get().activeRun;
        if (cur && fresh.id === cur.id && fresh.checkpointSeq < cur.checkpointSeq) return;
        if (fresh.id === get().activeRun?.id) set({ activeRun: fresh });
        set((s) => ({ runs: s.runs.map((r) => (r.id === fresh.id ? fresh : r)) }));
      },
      onEvent: () => {
        /* snapshots already carry full state; events drive nothing extra client-side */
      },
      onError: () => {
        /* reconnect handled by subscribeRun */
      },
    });
    set({ unsubscribe: unsub });
    void get().loadFiles(id);
  },

  closeRun: () => {
    get().unsubscribe?.();
    set({ activeRun: undefined, unsubscribe: undefined, files: [] });
  },

  control: async (action) => {
    const run = get().activeRun;
    if (!run) return;
    const { run: updated } = await api.controlRun(run.id, action);
    set((s) => ({
      activeRun: updated,
      runs: s.runs.map((r) => (r.id === updated.id ? updated : r)),
    }));
    useApp.getState().toast('info', `Run ${action} requested`);
  },

  loadFiles: async (id) => {
    try {
      const { files } = await api.runFiles(id);
      set({ files });
    } catch {
      set({ files: [] });
    }
  },
}));
