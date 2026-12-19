import { create } from 'zustand';
import type { BookshelfItem } from '@/types';
import * as api from '@/services/api';
import { readHistoryCache, writeHistoryCache } from '@/services/historyCache';
import { useAccount } from '@/stores/account';
import { humanizeError } from '@/utils/toast';

interface RecentHistoryState {
  history: BookshelfItem[];
  loading: boolean;
  error: string;
  freshAt: number;
  resetForAccount: (scope?: string) => void;
  refresh: (force?: boolean) => Promise<void>;
}

const accountScope = () => useAccount.getState().currentAccountId || 'guest';

export const useRecentHistory = create<RecentHistoryState>((set, get) => ({
  history: [],
  loading: false,
  error: '',
  freshAt: 0,

  resetForAccount: (scope = accountScope()) => {
    const cached = readHistoryCache(scope);
    set({ history: cached.items, freshAt: cached.at, loading: false, error: '' });
  },

  refresh: async (force = false) => {
    const scope = accountScope();
    if (!useAccount.getState().user) {
      const local = readHistoryCache(scope);
      set({ history: local.items, freshAt: local.at, loading: false, error: '' });
      return;
    }
    if (get().loading) return;
    if (!force && get().freshAt && Date.now() - get().freshAt < 60000) return;

    set({ loading: true, error: '' });
    try {
      const history = await api.history();
      if (accountScope() !== scope) return;
      writeHistoryCache(history, scope);
      set({ history, freshAt: Date.now(), loading: false });
    } catch (err) {
      if (accountScope() !== scope) return;
      set({ loading: false, error: humanizeError(err, '历史读取失败') });
    }
  },
}));

useAccount.subscribe((state, previous) => {
  if (state.currentAccountId === previous.currentAccountId) return;
  useRecentHistory.getState().resetForAccount(state.currentAccountId || 'guest');
});
