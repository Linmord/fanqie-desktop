import { imageSrc } from '@/utils/image';

/**
 * 改编剧封面缓存：封面 URL 带会轮换的 x-expires/x-signature，直接依赖
 * <img> 的原生缓存会每次换剧都重新下载。这里按去掉 query 的稳定 key
 * 缓存成 data URL：内存保证当次会话秒开，localStorage 保证重启后也能命中。
 */

const STORE_PREFIX = 'fanqie.dramaCover.v2:';
const INDEX_KEY = 'fanqie.dramaCover.v2.index';
const MAX_STORED = 28;
const MAX_ITEM_CHARS = 500_000;

const memory = new Map<string, string>();
const inflight = new Map<string, Promise<string>>();

function keyOf(url: string): string {
  const text = String(url || '').trim();
  if (!text) return '';
  try {
    const parsed = new URL(text);
    return parsed.origin + parsed.pathname;
  } catch {
    return text.split(/[?#]/)[0];
  }
}

function readIndex(): string[] {
  try {
    const raw = localStorage.getItem(INDEX_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function writeStored(key: string, dataUrl: string) {
  if (dataUrl.length > MAX_ITEM_CHARS) return;
  try {
    const index = readIndex().filter((item) => item !== key);
    while (index.length >= MAX_STORED) {
      const oldest = index.pop();
      if (oldest) localStorage.removeItem(STORE_PREFIX + oldest);
    }
    localStorage.setItem(STORE_PREFIX + key, dataUrl);
    index.unshift(key);
    localStorage.setItem(INDEX_KEY, JSON.stringify(index));
  } catch {
    // 配额满了就清掉旧封面，至少让本次封面进缓存；清不掉也无所谓，内存里还有。
    try {
      for (const old of readIndex()) localStorage.removeItem(STORE_PREFIX + old);
      localStorage.removeItem(INDEX_KEY);
      localStorage.setItem(STORE_PREFIX + key, dataUrl);
      localStorage.setItem(INDEX_KEY, JSON.stringify([key]));
    } catch {
      /* 忽略存储失败 */
    }
  }
}

function blobToDataURL(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('封面读取失败'));
    reader.readAsDataURL(blob);
  });
}

/** 同步读内存/本地缓存；没有缓存返回空字符串。 */
export function peekDramaCover(url: string): string {
  const key = keyOf(url);
  if (!key) return '';
  const hit = memory.get(key);
  if (hit) return hit;
  try {
    const saved = localStorage.getItem(STORE_PREFIX + key);
    if (saved) {
      memory.set(key, saved);
      return saved;
    }
  } catch {
    /* localStorage 不可用时只用内存 */
  }
  return '';
}

/** 下载并转成 data URL；失败时返回空字符串，让调用方回退到原始 URL。 */
export function loadDramaCover(url: string): Promise<string> {
  if (!url) return Promise.resolve('');
  const cached = peekDramaCover(url);
  if (cached) return Promise.resolve(cached);
  const key = keyOf(url);
  if (!key) return Promise.resolve('');
  const existing = inflight.get(key);
  if (existing) return existing;
  const job = (async () => {
    const response = await fetch(imageSrc(url), { mode: 'cors', credentials: 'omit' });
    if (!response.ok) throw new Error('封面下载失败: ' + response.status);
    const blob = await response.blob();
    const typed = blob.type ? blob : new Blob([blob], { type: 'image/jpeg' });
    const dataUrl = await blobToDataURL(typed);
    if (!dataUrl) throw new Error('封面为空');
    memory.set(key, dataUrl);
    writeStored(key, dataUrl);
    return dataUrl;
  })()
    .catch(() => '')
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, job);
  return job;
}

/** 提前把列表里的封面都读进缓存，打开展开抽屉时无需等待网络。 */
export function warmDramaCovers(urls: string[]) {
  const seen = new Set<string>();
  for (const url of urls) {
    if (!url) continue;
    const key = keyOf(url);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (!peekDramaCover(url)) void loadDramaCover(url);
  }
}
