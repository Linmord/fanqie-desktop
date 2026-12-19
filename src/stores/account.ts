import { create } from 'zustand';
import type { AccountInfo, FanqieUser } from '@/types';
import * as api from '@/services/api';
import { setCurrentAccountScope } from '@/services/accountScope';
import { migrateLegacyAccountState } from '@/services/accountState';

interface AccountState {
  user: FanqieUser | null;
  accounts: AccountInfo[];
  currentAccountId: string;
  ready: boolean;
  loginOpen: boolean;
  init: () => Promise<void>;
  refreshAccounts: () => Promise<AccountInfo[]>;
  setUser: (user: FanqieUser | null) => void;
  openLogin: () => void;
  closeLogin: () => void;
  cancelLogin: () => Promise<void>;
  switchAccount: (accountId: string) => Promise<AccountInfo>;
  removeAccount: (accountId: string) => Promise<AccountInfo[]>;
  logout: () => Promise<void>;
}

function currentIdOf(accounts: AccountInfo[], user: FanqieUser | null): string {
  return accounts.find((item) => item.current)?.id || user?.id || '';
}

function applyScope(accountId: string) {
  setCurrentAccountScope(accountId);
  if (accountId) migrateLegacyAccountState(accountId);
}

function userFromAccount(account: AccountInfo): FanqieUser {
  return {
    id: account.id,
    name: account.name,
    avatar: account.avatar,
    isVip: account.isVip,
  };
}

async function fetchSession(): Promise<{ user: FanqieUser | null; accounts: AccountInfo[] }> {
  const [user, accounts] = await Promise.all([
    api.getUser().catch(() => null),
    api.listAccounts().catch(() => [] as AccountInfo[]),
  ]);
  return { user, accounts };
}

export const useAccount = create<AccountState>((set, get) => ({
  user: null,
  accounts: [],
  currentAccountId: '',
  ready: false,
  loginOpen: false,

  init: async () => {
    const { user, accounts } = await fetchSession();
    const accountId = currentIdOf(accounts, user);
    applyScope(accountId);
    set({ user, accounts, currentAccountId: accountId, ready: true });
  },

  refreshAccounts: async () => {
    const accounts = await api.listAccounts().catch(() => [] as AccountInfo[]);
    const accountId = currentIdOf(accounts, get().user);
    applyScope(accountId);
    set({ accounts, currentAccountId: accountId });
    return accounts;
  },

  setUser: (user) => {
    const accountId = currentIdOf(get().accounts, user);
    applyScope(accountId);
    set({ user, currentAccountId: accountId });
  },

  openLogin: () => set({ loginOpen: true }),
  closeLogin: () => set({ loginOpen: false }),

  cancelLogin: async () => {
    set({ loginOpen: false });
    await api.cancelLogin();
    const accounts = await api.listAccounts().catch(() => null);
    if (!accounts) return;
    const nextId = currentIdOf(accounts, null);
    const active = accounts.find((account) => account.id === nextId) || null;
    applyScope(nextId);
    set({
      user: active ? userFromAccount(active) : null,
      accounts,
      currentAccountId: nextId,
    });
  },

  switchAccount: async (accountId) => {
    const switched = await api.switchAccount(accountId);
    const previous = get().accounts;
    const accounts = previous.some((account) => account.id === switched.id)
      ? previous.map((account) => (
        account.id === switched.id
          ? { ...account, ...switched, current: true }
          : { ...account, current: false }
      ))
      : [...previous.map((account) => ({ ...account, current: false })), { ...switched, current: true }];
    applyScope(switched.id);
    set({
      user: userFromAccount(switched),
      accounts,
      currentAccountId: switched.id,
      loginOpen: false,
    });
    return switched;
  },

  removeAccount: async (accountId) => {
    await api.removeAccount(accountId);
    const accounts = await api.listAccounts().catch(() => (
      get().accounts.filter((account) => account.id !== accountId)
    ));
    const active = accounts.find((account) => account.current) || accounts[0] || null;
    const nextId = active?.id || '';
    applyScope(nextId);
    set({
      user: active ? userFromAccount(active) : null,
      accounts,
      currentAccountId: nextId,
    });
    return accounts;
  },

  logout: async () => {
    await api.logout();
    const accounts = await api.listAccounts().catch(() => get().accounts);
    const active = accounts.find((account) => account.current) || accounts[0] || null;
    const nextId = active?.id || '';
    applyScope(nextId);
    set({
      user: active ? userFromAccount(active) : null,
      accounts,
      currentAccountId: nextId,
    });
  },
}));
