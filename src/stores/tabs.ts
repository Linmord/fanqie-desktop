import { create } from 'zustand';

export type SidebarTabKind = 'novel' | 'comic' | 'drama';

export const SIDEBAR_TAB_LIMITS = [2, 4, 6] as const;
export type SidebarTabLimit = (typeof SIDEBAR_TAB_LIMITS)[number];

export interface SidebarTab {
  bookId: string;
  title: string;
  cover: string;
  kind: SidebarTabKind;
  href: string;
  openedAt: number;
}

interface OpenSidebarTab {
  bookId: string;
  title: string;
  cover: string;
  kind: SidebarTabKind;
  href: string;
}

interface SidebarTabsState {
  tabs: SidebarTab[];
  limit: SidebarTabLimit;
  openTab: (tab: OpenSidebarTab) => void;
  closeTab: (bookId: string) => void;
  setLimit: (limit: SidebarTabLimit) => void;
}

const LIMIT_KEY = 'fanqie.sidebar.tabs.limit';
const DEFAULT_LIMIT: SidebarTabLimit = 4;

function normalizeLimit(value: unknown): SidebarTabLimit {
  const n = Number(value);
  return (SIDEBAR_TAB_LIMITS as readonly number[]).includes(n)
    ? n as SidebarTabLimit
    : DEFAULT_LIMIT;
}

function readLimit(): SidebarTabLimit {
  try {
    return normalizeLimit(localStorage.getItem(LIMIT_KEY));
  } catch {
    return DEFAULT_LIMIT;
  }
}

function writeLimit(limit: SidebarTabLimit) {
  try {
    localStorage.setItem(LIMIT_KEY, String(limit));
  } catch {
    /* 上限存不下时，本次运行仍按当前选择工作 */
  }
}

export const useSidebarTabs = create<SidebarTabsState>((set) => ({
  tabs: [],
  limit: readLimit(),

  openTab: (input) => set((state) => {
    if (!input.bookId || !input.href) return state;
    const lastOpenedAt = state.tabs[state.tabs.length - 1]?.openedAt ?? 0;
    const tab: SidebarTab = {
      ...input,
      title: input.title.trim() || input.bookId,
      openedAt: Math.max(Date.now(), lastOpenedAt + 1),
    };
    return {
      tabs: [
        ...state.tabs.filter((item) => item.bookId !== input.bookId),
        tab,
      ].slice(-state.limit),
    };
  }),

  closeTab: (bookId) => set((state) => ({
    tabs: state.tabs.filter((tab) => tab.bookId !== bookId),
  })),

  setLimit: (value) => {
    const limit = normalizeLimit(value);
    writeLimit(limit);
    set((state) => ({
      limit,
      tabs: state.tabs.slice(-limit),
    }));
  },
}));
