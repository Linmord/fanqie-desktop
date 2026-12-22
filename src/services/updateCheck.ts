import * as api from '@/services/api';
import type { UpdateInfo } from '@/types';

const UPDATE_CACHE_MS = 10 * 60 * 1000;

let cachedUpdate: UpdateInfo | null = null;
let cachedAt = 0;
let inflight: Promise<UpdateInfo> | null = null;

export function peekUpdateCache(): UpdateInfo | null {
  if (!cachedUpdate || Date.now() - cachedAt >= UPDATE_CACHE_MS) return null;
  return cachedUpdate;
}

export function checkUpdateShared(force = false): Promise<UpdateInfo> {
  if (inflight) return inflight;
  if (!force) {
    const cached = peekUpdateCache();
    if (cached) return Promise.resolve(cached);
  }
  const request = api
    .checkUpdate()
    .then((result) => {
      cachedUpdate = result;
      cachedAt = Date.now();
      return result;
    })
    .finally(() => {
      if (inflight === request) inflight = null;
    });
  inflight = request;
  return request;
}
