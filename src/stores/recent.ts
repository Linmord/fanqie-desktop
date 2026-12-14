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
  refresh: (force?: boolean) => Promise<void>;
}

const cached = readHistoryCache();

export const useRecentHistory = create<RecentHistoryState>((set, get) => ({
  history: cached.items,
  loading: false,
  error: '',
  freshAt: cached.at,

  refresh: async (force = false) => {
    if (!useAccount.getState().user) {
      const local = readHistoryCache();
      set({ history: local.items, freshAt: local.at, loading: false, error: '' });
      return;
    }
    if (get().loading) return;
    if (!force && get().freshAt && Date.now() - get().freshAt < 60000) return;

    set({ loading: true, error: '' });
    try {
      const history = await api.history();
      writeHistoryCache(history);
      set({ history, freshAt: Date.now(), loading: false });
    } catch (err) {
      set({ loading: false, error: humanizeError(err, '历史读取失败') });
    }
  },
}));
