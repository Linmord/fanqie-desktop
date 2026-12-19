import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { create } from 'zustand';
import {
  previousNavEntry,
  reduceNavStack,
  type AppNavEntry,
  type NavHistoryAction,
} from '@/services/navStack';

interface NavHistoryState {
  stack: AppNavEntry[];
  sync: (current: AppNavEntry, action: NavHistoryAction) => void;
  reset: () => void;
}

export const useNavHistory = create<NavHistoryState>((set) => ({
  stack: [],
  sync: (current, action) => set((state) => ({
    stack: reduceNavStack(state.stack, current, action),
  })),
  reset: () => set({ stack: [] }),
}));

export function useAppBack() {
  const nav = useNavigate();
  const stack = useNavHistory((state) => state.stack);
  const previous = previousNavEntry(stack);

  const goBack = useCallback(() => {
    if (!previous) return false;
    const currentIdx = Number(
      (window.history.state as { idx?: unknown } | null)?.idx,
    );
    const directTarget = previous.synthetic || (
      typeof previous.historyIdx === 'number' &&
      Number.isFinite(currentIdx) &&
      previous.historyIdx !== currentIdx - 1
    );
    if (directTarget) {
      nav(previous.href, { replace: true });
    } else {
      nav(-1);
    }
    return true;
  }, [nav, previous]);

  return { canGoBack: !!previous, previous, goBack };
}
