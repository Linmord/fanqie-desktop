import type { DramaAdaptation } from './dramaAdaptations';
import {
  dramaSeasonLabel,
  dramaSeasonLabelOf,
  nextDramaSeason,
  type DramaAdaptationLayout,
} from './dramaAdaptationGroups.ts';
import { episodePanelSeasons } from './episodeSeasons.ts';

/** 后端 dramaSeasons RPC 返回的季条目（字段与后端契约一致）。 */
export interface DramaSeasonItem {
  seriesId: string;
  title: string;
  label: string;
  episodeCount: number;
  cover?: string;
  contentType?: number;
  videoPlatform?: number;
  videoCategory?: string;
  dramaType?: string;
  relatedAlbumId?: string;
  playable?: boolean;
  /** 0-based 顺序索引（即季先后顺序） */
  order?: number;
  /** 1-based 季序号 */
  seasonOrder?: number;
}

export interface DramaSeasonsResponse {
  albumId?: string;
  albumSerialCount?: number;
  /** 当前剧在合集里的季序号（1-based） */
  currentOrder?: number;
  /** 保序的全部有效季 seriesId（含当前季） */
  seriesIds?: string[];
  /** 后端表示本次合集季列表为部分结果（有季拉取失败） */
  partial?: boolean;
  seasons: DramaSeasonItem[];
}

/** 合集季列表转成的改编剧条目：额外带一个角标 label，其余字段与 DramaAdaptation 兼容。 */
export type AlbumSeasonAdaptation = DramaAdaptation & { label?: string };

function textOf(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function numberOf(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function pick(obj: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (obj[key] !== undefined && obj[key] !== null) return obj[key];
  }
  return undefined;
}

function parseSeasonItem(raw: unknown, index: number): DramaSeasonItem | null {
  const data = recordOf(raw);
  if (!data) return null;
  const seriesId = textOf(pick(data, 'seriesId', 'series_id'));
  if (!seriesId) return null;
  const title = textOf(data.title) || textOf(data.series_title) || textOf(data.seriesTitle) || seriesId;
  const label = textOf(data.label) || dramaSeasonLabel(title);
  const order = numberOf(pick(data, 'order', 'seasonIndex', 'season_index'));
  const seasonOrder = numberOf(pick(data, 'seasonOrder', 'season_order'));
  return {
    seriesId,
    title,
    label,
    episodeCount: numberOf(pick(data, 'episodeCount', 'episode_count')) || 0,
    cover: textOf(data.cover),
    contentType: numberOf(pick(data, 'contentType', 'content_type')) || 0,
    videoPlatform: numberOf(pick(data, 'videoPlatform', 'video_platform')) || 0,
    videoCategory: textOf(pick(data, 'videoCategory', 'video_category')),
    dramaType: textOf(pick(data, 'dramaType', 'drama_type')),
    relatedAlbumId: textOf(pick(data, 'relatedAlbumId', 'related_album_id')),
    playable: data.playable !== false,
    order: order === undefined ? index : order,
    seasonOrder,
  };
}

/** 容错解析 dramaSeasons 返回值：字符串 JSON / data 包裹 / 字段缺失 / seasons 非数组都兜住。 */
export function parseDramaSeasonsResponse(raw: unknown): DramaSeasonsResponse {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      value = null;
    }
  }
  const body = recordOf(value) || {};
  const nested = recordOf(body.data);
  const data = nested && !Array.isArray(body.seasons) ? nested : body;
  const rawSeasons = Array.isArray(data.seasons) ? data.seasons : [];
  const seasons: DramaSeasonItem[] = [];
  const seen = new Set<string>();
  rawSeasons.forEach((entry, index) => {
    const item = parseSeasonItem(entry, index);
    if (!item || seen.has(item.seriesId)) return;
    seen.add(item.seriesId);
    seasons.push(item);
  });
  const rawSeriesIds = Array.isArray(data.seriesIds)
    ? data.seriesIds
    : Array.isArray(data.series_ids)
      ? data.series_ids
      : [];
  const seriesIds: string[] = [];
  for (const id of rawSeriesIds) {
    const text = textOf(id);
    if (text && !seriesIds.includes(text)) seriesIds.push(text);
  }
  const albumId = textOf(pick(data, 'albumId', 'album_id'));
  const albumSerialCount = numberOf(pick(data, 'albumSerialCount', 'album_serial_count'));
  const currentOrder = numberOf(pick(data, 'currentOrder', 'current_order'));
  const partialRaw = pick(data, 'partial', 'partialFailed', 'partial_failed');
  const partial = partialRaw === true || partialRaw === 1 || partialRaw === '1' || partialRaw === 'true';
  return {
    albumId: albumId || undefined,
    albumSerialCount,
    currentOrder,
    seriesIds,
    partial: partial || undefined,
    seasons,
  };
}

/**
 * 把后端合集季列表转成播放页用的改编剧数组。
 * 少于 2 季时返回空数组（与选集面板「≥2 季才显示季条」规则一致）。
 */
export function toAlbumSeasonItems(
  res: DramaSeasonsResponse | null | undefined,
  currentSeriesId: string,
): AlbumSeasonAdaptation[] {
  const seasons = Array.isArray(res?.seasons) ? res!.seasons : [];
  const currentId = String(currentSeriesId || '').trim();
  const seen = new Set<string>();
  const out: AlbumSeasonAdaptation[] = [];
  for (const season of seasons) {
    if (!season) continue;
    const seriesId = String(season.seriesId || '').trim();
    if (!seriesId || seen.has(seriesId)) continue;
    seen.add(seriesId);
    const index = out.length;
    const title = String(season.title || '').trim()
      || String(season.label || '').trim()
      || seriesId;
    const label = dramaSeasonLabel(title)
      || String(season.label || '').trim()
      || `第${index + 1}季`;
    const order = typeof season.order === 'number' && Number.isFinite(season.order)
      ? season.order
      : index;
    out.push({
      seriesId,
      cover: season.cover || '',
      title,
      episodeCount: Number(season.episodeCount) || 0,
      contentType: Number(season.contentType) || 0,
      videoPlatform: Number(season.videoPlatform) || 0,
      videoCategory: season.videoCategory || '',
      dramaType: season.dramaType || '',
      // 合集响应自带 albumId 时优先用它：避免各季 relatedAlbumId 缺失/不一致被拆成多个系列
      relatedAlbumId: res?.albumId || season.relatedAlbumId || '',
      playable: season.playable !== false,
      isMain: seriesId === currentId,
      order,
      label,
    });
  }
  return out.length >= 2 ? out : [];
}

/**
 * 选集面板季条：
 * - 合集季列表 ≥2 且包含当前剧时优先用它（无原著也能显示十二季）；
 * - 否则回退到原著改编剧的系列分组（兼容老剧 / 后端合集接口未命中）。
 */
export function selectEpisodePanelSeasons(
  albumItems: AlbumSeasonAdaptation[] | null | undefined,
  layout: DramaAdaptationLayout | null | undefined,
  currentSeriesId: string,
): Array<{ seriesId: string; label: string; title: string }> {
  const currentId = String(currentSeriesId || '').trim();
  const album = Array.isArray(albumItems) ? albumItems : [];
  if (album.length >= 2 && currentId && album.some((it) => it.seriesId === currentId)) {
    return episodePanelSeasons(album.map((it, index) => ({
      seriesId: it.seriesId,
      label: it.label || dramaSeasonLabel(it.title) || `第${index + 1}季`,
      title: it.title || it.seriesId,
    })));
  }
  const group = layout?.series?.find((g) => g.items.some((it) => it.seriesId === currentId));
  if (!group) return [];
  return episodePanelSeasons(group.items.map((it) => ({
    seriesId: it.seriesId,
    label: dramaSeasonLabelOf(it),
    title: it.title,
  })));
}

/**
 * 下一季：
 * - 当前剧在合集季列表里时，按合集顺序取下一项；已是最后一季则返回 undefined（不循环）；
 * - 当前剧不在合集列表里（或合集列表不足 2 项）时，回退到原著改编剧的系列分组。
 */
export function selectNextSeason(
  albumItems: AlbumSeasonAdaptation[] | null | undefined,
  layout: DramaAdaptationLayout | null | undefined,
  currentSeriesId: string,
): DramaAdaptation | undefined {
  const currentId = String(currentSeriesId || '').trim();
  if (!currentId) return undefined;
  const album = Array.isArray(albumItems) ? albumItems : [];
  if (album.length >= 2) {
    const index = album.findIndex((it) => it.seriesId === currentId);
    if (index >= 0) {
      const next = album[index + 1];
      return next && next.seriesId && next.seriesId !== currentId ? next : undefined;
    }
  }
  return nextDramaSeason(layout || { series: [], other: [] }, currentId);
}

/** 正常合集季列表缓存 TTL：短期复用避免频繁 RPC，又能在后端缺季自愈后 3 分钟内恢复。 */
export const DRAMA_SEASONS_CACHE_TTL_MS = 3 * 60 * 1000;
/** 空结果（不足 2 季）或 partial 部分结果只短暂缓存，让偶发缺季尽快自愈。 */
export const DRAMA_SEASONS_SHORT_TTL_MS = 5 * 1000;

interface SeasonsCacheEntry {
  promise: Promise<DramaSeasonsResponse>;
  expiresAt: number;
  ttlMs: number;
}

const seasonsCache = new Map<string, SeasonsCacheEntry>();

export function dramaSeasonsCacheTtlMs(res: DramaSeasonsResponse | null | undefined): number {
  const seasons = Array.isArray(res?.seasons) ? res!.seasons : [];
  if (seasons.length < 2 || res?.partial === true) return DRAMA_SEASONS_SHORT_TTL_MS;
  return DRAMA_SEASONS_CACHE_TTL_MS;
}

export function clearDramaSeasonsCache(seriesId?: string): void {
  const id = String(seriesId || '').trim();
  if (id) seasonsCache.delete(id);
  else seasonsCache.clear();
}

export interface LoadDramaSeasonsOptions {
  now?: () => number;
  load?: (seriesId: string) => Promise<unknown>;
}

/**
 * 拉一部剧所属合集的全部季列表：按 seriesId 缓存 Promise 并带 TTL。
 * - 正常结果缓存 3 分钟；
 * - 空结果（seasons < 2）或 partial === true 只缓存 5 秒；
 * - 失败不缓存，下次可立即重试；过期后重新拉取。
 * 动态引入 api 让本模块的纯函数可以在 Node 单测里直接导入。
 */
export function loadDramaSeasons(
  seriesId: string,
  options: LoadDramaSeasonsOptions = {},
): Promise<DramaSeasonsResponse> {
  const id = String(seriesId || '').trim();
  if (!id) return Promise.resolve({ seasons: [] });
  const now = options.now || Date.now;
  const hit = seasonsCache.get(id);
  if (hit && now() < hit.expiresAt) return hit.promise;
  if (hit) seasonsCache.delete(id);
  const fetchRaw = options.load || ((seriesIdValue: string) =>
    import('./api').then((mod) => mod.dramaSeasons(seriesIdValue)));
  const job = Promise.resolve()
    .then(() => fetchRaw(id))
    .then(parseDramaSeasonsResponse)
    .then((res) => {
      const current = seasonsCache.get(id);
      if (current && current.promise === job) {
        current.ttlMs = dramaSeasonsCacheTtlMs(res);
        current.expiresAt = now() + current.ttlMs;
      }
      return res;
    })
    .catch((err) => {
      if (seasonsCache.get(id)?.promise === job) seasonsCache.delete(id);
      throw err;
    });
  seasonsCache.set(id, {
    promise: job,
    expiresAt: now() + DRAMA_SEASONS_CACHE_TTL_MS,
    ttlMs: DRAMA_SEASONS_CACHE_TTL_MS,
  });
  return job;
}
