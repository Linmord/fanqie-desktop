import { isAppStateHydrated, patchAppState, readAppState } from './appState';
import { currentAccountScope } from './accountScope';

export const ACCOUNT_STATE_KEY = 'accountState';
const LEGACY_MIGRATED_KEY = 'accountStateLegacyMigrated';
const LEGACY_SCOPED_KEYS = [
  'audioHistory',
  'dramaHistory',
  'dramaProgress',
  'dramaQuality',
  'playerPrefs',
];

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function readAccountBucket(scope = currentAccountScope()): Record<string, unknown> {
  const root = asRecord(readAppState()[ACCOUNT_STATE_KEY]);
  return asRecord(root?.[scope]) || {};
}

export function readAccountState<T>(key: string, fallback: T, scope = currentAccountScope()): T {
  const bucket = readAccountBucket(scope);
  return key in bucket ? bucket[key] as T : fallback;
}

export function patchAccountState(patch: Record<string, unknown>, scope = currentAccountScope()) {
  const root = asRecord(readAppState()[ACCOUNT_STATE_KEY]) || {};
  const bucket = asRecord(root[scope]) || {};
  const nextRoot = {
    ...root,
    [scope]: { ...bucket, ...patch },
  };
  void patchAppState({ [ACCOUNT_STATE_KEY]: nextRoot });
}

/** 首次升级到按账号隔离时，把旧版全局设置归入当前主账号，只迁移一次。 */
export function migrateLegacyAccountState(scope: string): void {
  if (!scope || scope === 'guest' || !isAppStateHydrated()) return;
  const state = readAppState();
  if (state[LEGACY_MIGRATED_KEY] === true) return;
  const root = asRecord(state[ACCOUNT_STATE_KEY]) || {};
  const bucket = asRecord(root[scope]) || {};
  let changed = false;
  for (const key of LEGACY_SCOPED_KEYS) {
    if (key in state && !(key in bucket)) {
      bucket[key] = state[key];
      changed = true;
    }
  }
  const nextRoot = changed ? { ...root, [scope]: bucket } : root;
  void patchAppState({
    ...(changed ? { [ACCOUNT_STATE_KEY]: nextRoot } : {}),
    [LEGACY_MIGRATED_KEY]: true,
  });
}
