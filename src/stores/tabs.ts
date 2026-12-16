import { create } from 'zustand';
import { hydrateAppState, patchAppState, readAppState } from '@/services/appState';

export type SidebarTabKind = 'novel' | 'comic' | 'drama' | 'audio';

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
  closeTab: (bookId: string, kind: SidebarTabKind) => void;
  setLimit: (limit: SidebarTabLimit) => void;
}

const LIMIT_KEY = 'fanqie.sidebar.tabs.limit';
const STATE_KEY = 'sidebarTabs';
const DEFAULT_LIMIT: SidebarTabLimit = 4;
const TAB_KINDS: SidebarTabKind[] = ['novel', 'comic', 'drama', 'audio'];
const MAX_BOOK_ID_LENGTH = 200;
const MAX_TITLE_LENGTH = 200;
const MAX_COVER_LENGTH = 4096;
const MAX_HREF_LENGTH = 2048;
const tabKey = (tab: Pick<SidebarTab, 'bookId' | 'kind'>) => `${tab.kind}:${tab.bookId}`;

function isSidebarTabKind(value: unknown): value is SidebarTabKind {
  return typeof value === 'string' && (TAB_KINDS as readonly string[]).includes(value);
}

function isInternalHref(value: string): boolean {
  return value.length > 0
    && value.length <= MAX_HREF_LENGTH
    && value.startsWith('/')
    && !value.startsWith('//')
    && !value.includes('\\')
    && !/[\u0000-\u001f\u007f]/.test(value);
}

function normalizeTab(value: unknown): SidebarTab | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (!isSidebarTabKind(candidate.kind)) return null;
  if (typeof candidate.bookId !== 'string') return null;
  const bookId = candidate.bookId.trim();
  if (!bookId || bookId.length > MAX_BOOK_ID_LENGTH) return null;
  if (typeof candidate.href !== 'string') return null;
  const href = candidate.href.trim();
  if (!isInternalHref(href)) return null;
  const openedAt = candidate.openedAt;
  if (typeof openedAt !== 'number' || !Number.isSafeInteger(openedAt) || openedAt <= 0) return null;
  const title = typeof candidate.title === 'string' ? candidate.title.trim() : '';
  const cover = typeof candidate.cover === 'string' && candidate.cover.length <= MAX_COVER_LENGTH
    ? candidate.cover
    : '';
  return {
    bookId,
    title: title.slice(0, MAX_TITLE_LENGTH) || bookId,
    cover,
    kind: candidate.kind,
    href,
    openedAt,
  };
}

function normalizeTabs(value: unknown): SidebarTab[] {
  if (!Array.isArray(value)) return [];
  const tabs: SidebarTab[] = [];
  for (const entry of value) {
    const tab = normalizeTab(entry);
    if (tab) tabs.push(tab);
  }
  return tabs;
}

function trimTabs(tabs: SidebarTab[], limit: number): SidebarTab[] {
  if (limit <= 0) return [];
  const latest = new Map<string, SidebarTab>();
  for (const tab of tabs) {
    if (!isSidebarTabKind(tab.kind)) continue;
    const key = tabKey(tab);
    const current = latest.get(key);
    if (!current || current.openedAt <= tab.openedAt) latest.set(key, tab);
  }
  const allowed = new Set<string>();
  for (const kind of TAB_KINDS) {
    [...latest.values()]
      .filter((tab) => tab.kind === kind)
      .sort((a, b) => a.openedAt - b.openedAt)
      .slice(-limit)
      .forEach((tab) => allowed.add(tabKey(tab)));
  }
  return [...latest.values()].filter((tab) => allowed.has(tabKey(tab)));
}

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

let tabsRevision = 0;

export const useSidebarTabs = create<SidebarTabsState>((set, get) => ({
  tabs: [],
  limit: DEFAULT_LIMIT,

  openTab: (input) => {
    const state = get();
    const lastOpenedAt = state.tabs.reduce(
      (latest, tab) => Math.max(latest, tab.openedAt),
      0,
    );
    const tab = normalizeTab({
      ...input,
      openedAt: Math.max(Date.now(), lastOpenedAt + 1),
    });
    if (!tab) return;
    const next = [
      ...state.tabs.filter((item) => tabKey(item) !== tabKey(tab)),
      tab,
    ];
    const tabs = trimTabs(next, state.limit);
    set({ tabs });
    tabsRevision += 1;
    void patchAppState({ [STATE_KEY]: tabs });
  },

  closeTab: (bookId, kind) => {
    const current = get().tabs;
    const tabs = current.filter((tab) => !(tab.bookId === bookId && tab.kind === kind));
    if (tabs.length === current.length) return;
    set({ tabs });
    tabsRevision += 1;
    void patchAppState({ [STATE_KEY]: tabs });
  },

  setLimit: (value) => {
    const limit = normalizeLimit(value);
    const tabs = trimTabs(get().tabs, limit);
    writeLimit(limit);
    set({
      limit,
      tabs,
    });
    tabsRevision += 1;
    void patchAppState({ sidebarTabLimit: limit, [STATE_KEY]: tabs });
  },
}));

export async function hydrateSidebarTabs() {
  const revision = tabsRevision;
  await hydrateAppState();
  const appState = readAppState();
  const limit = normalizeLimit(appState.sidebarTabLimit ?? readLimit());
  const hasSavedTabs = Array.isArray(appState[STATE_KEY]);
  const savedTabs = normalizeTabs(appState[STATE_KEY]);
  useSidebarTabs.setState((state) => ({
    limit,
    tabs: hasSavedTabs && revision === tabsRevision
      ? trimTabs(savedTabs, limit)
      : trimTabs(state.tabs, limit),
  }));
}
