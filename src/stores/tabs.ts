import { create } from 'zustand';
import { hydrateAppState, patchAppState, readAppState } from '@/services/appState';
import { currentAccountScope } from '@/services/accountScope';
import { useAccount } from '@/stores/account';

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
  scope: string;
  byAccount: Record<string, SidebarTab[]>;
  legacyTabs: SidebarTab[] | null;
  openTab: (tab: OpenSidebarTab) => void;
  closeTab: (bookId: string, kind: SidebarTabKind) => void;
  setLimit: (limit: SidebarTabLimit) => void;
  switchScope: (scope: string) => void;
}

const LIMIT_KEY = 'fanqie.sidebar.tabs.limit';
const STATE_KEY = 'sidebarTabsByAccount';
const LEGACY_STATE_KEY = 'sidebarTabs';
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

function normalizeTabsByAccount(value: unknown): Record<string, SidebarTab[]> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, SidebarTab[]> = {};
  for (const [scope, tabs] of Object.entries(value as Record<string, unknown>)) {
    if (!scope || !Array.isArray(tabs)) continue;
    out[scope] = normalizeTabs(tabs);
  }
  return out;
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
  scope: currentAccountScope(),
  byAccount: {},
  legacyTabs: null,

  openTab: (input) => {
    const state = get();
    const scope = currentAccountScope();
    const currentTabs = state.byAccount[scope] || state.tabs;
    const lastOpenedAt = currentTabs.reduce(
      (latest, tab) => Math.max(latest, tab.openedAt),
      0,
    );
    const tab = normalizeTab({
      ...input,
      openedAt: Math.max(Date.now(), lastOpenedAt + 1),
    });
    if (!tab) return;
    const next = [
      ...currentTabs.filter((item) => tabKey(item) !== tabKey(tab)),
      tab,
    ];
    const tabs = trimTabs(next, state.limit);
    const byAccount = { ...state.byAccount, [scope]: tabs };
    set({ scope, tabs, byAccount });
    tabsRevision += 1;
    void patchAppState({ [STATE_KEY]: byAccount });
  },

  closeTab: (bookId, kind) => {
    const state = get();
    const scope = currentAccountScope();
    const current = state.byAccount[scope] || state.tabs;
    const tabs = current.filter((tab) => !(tab.bookId === bookId && tab.kind === kind));
    if (tabs.length === current.length) return;
    const byAccount = { ...state.byAccount, [scope]: tabs };
    set({ scope, tabs, byAccount });
    tabsRevision += 1;
    void patchAppState({ [STATE_KEY]: byAccount });
  },

  setLimit: (value) => {
    const state = get();
    const limit = normalizeLimit(value);
    const scope = currentAccountScope();
    const tabs = trimTabs(state.byAccount[scope] || state.tabs, limit);
    const byAccount = { ...state.byAccount, [scope]: tabs };
    writeLimit(limit);
    set({ limit, scope, tabs, byAccount });
    tabsRevision += 1;
    void patchAppState({ sidebarTabLimit: limit, [STATE_KEY]: byAccount });
  },

  switchScope: (next) => {
    const state = get();
    const scope = String(next || '').trim() || 'guest';
    let { byAccount, legacyTabs } = state;
    let changed = false;
    if (!(scope in byAccount)) {
      let seeded: SidebarTab[] = [];
      if (legacyTabs) {
        seeded = trimTabs(legacyTabs, state.limit);
        legacyTabs = null;
      }
      byAccount = { ...byAccount, [scope]: seeded };
      changed = true;
    }
    const rawTabs = byAccount[scope] || [];
    const tabs = trimTabs(rawTabs, state.limit);
    if (tabs.length !== rawTabs.length) {
      byAccount = { ...byAccount, [scope]: tabs };
      changed = true;
    }
    if (changed) void patchAppState({ [STATE_KEY]: byAccount });
    set({ scope, tabs, byAccount, legacyTabs });
  },
}));

useAccount.subscribe((state, prev) => {
  if (state.currentAccountId === prev.currentAccountId) return;
  useSidebarTabs.getState().switchScope(state.currentAccountId || 'guest');
});

export async function hydrateSidebarTabs() {
  const revision = tabsRevision;
  await hydrateAppState();
  const appState = readAppState();
  const limit = normalizeLimit(appState.sidebarTabLimit ?? readLimit());
  const byAccount = normalizeTabsByAccount(appState[STATE_KEY]);
  const legacyRaw = appState[LEGACY_STATE_KEY];
  const legacyTabs = Object.keys(byAccount).length === 0 && Array.isArray(legacyRaw)
    ? normalizeTabs(legacyRaw)
    : null;
  const scope = currentAccountScope();
  const tabs = trimTabs(byAccount[scope] || [], limit);
  useSidebarTabs.setState((state) => {
    if (revision !== tabsRevision) {
      return {
        limit,
        byAccount: { ...byAccount, [state.scope]: state.tabs },
        legacyTabs,
      };
    }
    return { limit, scope, byAccount, legacyTabs, tabs };
  });
}
