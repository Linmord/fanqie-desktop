import * as api from './api';

export type AppState = Record<string, unknown>;

let current: AppState = {};
let hydrated = false;
let pending: Promise<void> | null = null;
let dirtyPatch: AppState = {};
let saveChain: Promise<void> = Promise.resolve();

export function hydrateAppState(): Promise<void> {
  if (hydrated) return Promise.resolve();
  if (!pending) {
    pending = api
      .getAppState()
      .then((state) => {
        current = {
          ...(state && typeof state === 'object' ? state : {}),
          ...dirtyPatch,
        };
        dirtyPatch = {};
        hydrated = true;
      })
      .catch(() => {
        pending = null;
        return undefined;
      });
  }
  return pending;
}

export async function patchAppState(patch: AppState) {
  dirtyPatch = { ...dirtyPatch, ...patch };
  current = { ...current, ...patch };
  const task = saveChain.then(async () => {
    if (!hydrated) await hydrateAppState();
    try {
      await api.saveAppState({ ...current });
    } catch {
      /* 本地服务不可用时保住内存状态，下次启动自然重试 */
    }
  });
  saveChain = task.catch(() => undefined);
  await task;
}

export function readAppState(): AppState {
  return current;
}

export function isAppStateHydrated(): boolean {
  return hydrated;
}
