import { dramaProbe, dramaProbeBatch, dramaTimePoint } from './api';
import { parseDramaTimePoint } from './dramaParse';
import type { DramaTimePointMap } from '../types';
import { isPlayableAdaptation, type DramaProbeInfo } from './dramaAdaptationFilter';

export interface DramaAdaptation {
  seriesId: string;
  cover: string;
  title: string;
  episodeCount: number;
  contentType: number;
  videoPlatform: number;
  videoCategory: string;
  dramaType: string;
  /** 上游 series 的 related_album_id：同系列的季共用同一 album，同名独立版靠它区分 */
  relatedAlbumId?: string;
  playable: boolean;
  /** 服务端 match_video_id 指向的主改编剧 */
  isMain: boolean;
  /** 封面表里的原始顺序，用作稳定排序 */
  order: number;
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/** 探活 / 详情返回统一拍平；contentType 保留原始数字。 */
export function parseDramaProbe(raw: unknown): DramaProbeInfo {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      value = null;
    }
  }
  const body = recordOf(value) || {};
  const data = recordOf(body.data) || body;
  return {
    title: textOf(data.title) || textOf(data.series_title) || textOf(data.seriesTitle),
    episodeCount: Number(data.episodeCount ?? data.episode_count ?? data.episode_cnt) || 0,
    contentType: Number(data.contentType ?? data.content_type) || 0,
    videoPlatform: Number(data.videoPlatform ?? data.video_platform) || 0,
    videoCategory: textOf(data.videoCategory) || textOf(data.video_category_type),
    dramaType: textOf(data.dramaType) || textOf(data.drama_type),
    playable: data.playable === true,
    relatedNovelBookId: textOf(data.relatedNovelBookId) || textOf(data.related_novel_book_id),
    relatedAlbumId: textOf(data.relatedAlbumId) || textOf(data.related_album_id),
  };
}

const probeCache = new Map<string, Promise<DramaProbeInfo>>();
const bookCache = new Map<string, Promise<DramaAdaptation[]>>();
const PROBE_CONCURRENCY = 12;

function probe(seriesId: string): Promise<DramaProbeInfo> {
  const hit = probeCache.get(seriesId);
  if (hit) return hit;
  const job = dramaProbe(seriesId)
    .then(parseDramaProbe)
    .catch(() => {
      // 网络失败不缓存，避免一次抖动把整本书判成没有改编剧
      probeCache.delete(seriesId);
      return {
        title: '',
        episodeCount: 0,
        contentType: 0,
        videoPlatform: 0,
        videoCategory: '',
        dramaType: '',
        playable: false,
        relatedNovelBookId: '',
        relatedAlbumId: '',
      };
    });
  probeCache.set(seriesId, job);
  return job;
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      out[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * 拉一本书的全部改编短剧。
 *
 * 候选来自 NovelToVideoMap.series_id 与 video_cover_map；后者混着大量
 * 「第 N 章」单集切片（contentType=1001），必须逐个探活并过滤。
 */
export function loadDramaAdaptations(
  bookId: string,
  currentSeriesId = '',
  onUpdate?: (items: DramaAdaptation[]) => void,
): Promise<DramaAdaptation[]> {
  const id = String(bookId || '').trim();
  if (!id) return Promise.resolve([]);
  // 同一本书的改编剧列表与当前看的是哪一部无关；按书缓存，
  // 切剧后不再重拉 timepoint（否则封面签名变了，图片也会重新下载）。
  const cacheKey = id;
  const hit = bookCache.get(cacheKey);
  if (hit) return hit;
  const job = dramaTimePoint(id)
    .then(async (raw) => {
      const map: DramaTimePointMap = parseDramaTimePoint(raw);
      const root = (() => {
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          const obj = raw as Record<string, unknown>;
          const data = obj.data && typeof obj.data === 'object' ? obj.data as Record<string, unknown> : obj;
          return data;
        }
        return {};
      })();
      const coverMap = (root.video_cover_map && typeof root.video_cover_map === 'object'
        ? root.video_cover_map : {}) as Record<string, unknown>;
      // 改编剧列表来自 video_cover_map：每一个 key 就是一部剧的 series_id；
      // NovelToVideoMap 只绑定当前正在播的那一部（约 55 章），不能当候选全集。
      // video_cover_map 里有原书自己（漫画/图文书常见）——它的 seriesId 就是 bookId，
      // 探活会回 type=1/platform=0 的「1 集真人讲书」，其实是原书自身，不能当改编列出来。
      const ids = Array.from(new Set([
        currentSeriesId,
        ...Object.keys(coverMap),
      ].filter(Boolean))).filter((seriesId) => seriesId !== id);
      const found: DramaAdaptation[] = [];
      const ordered = () => [...found].sort(
        (a, b) => Number(b.isMain) - Number(a.isMain) || a.order - b.order,
      );
      let batch: Record<string, unknown> | null = null;
      try {
        const rawBatch = await dramaProbeBatch(ids);
        if (rawBatch && typeof rawBatch === 'object' && !Array.isArray(rawBatch)) {
          batch = rawBatch as Record<string, unknown>;
        }
      } catch {
        batch = null;
      }
      const probed = await mapWithConcurrency(ids, PROBE_CONCURRENCY, async (seriesId, order) => {
        let info: DramaProbeInfo;
        if (batch && Object.prototype.hasOwnProperty.call(batch, seriesId)) {
          info = parseDramaProbe(batch[seriesId]);
          probeCache.set(seriesId, Promise.resolve(info));
        } else {
          info = await probe(seriesId);
        }
        const current = seriesId === currentSeriesId;
        const valid = isPlayableAdaptation(info, id);
        if (!valid && !current) return null;
        const item: DramaAdaptation = {
          seriesId,
          cover: map.videoCover[seriesId] || '',
          title: info.title || (current ? '当前短剧' : `改编短剧 ${order + 1}`),
          episodeCount: info.episodeCount,
          contentType: info.contentType,
          videoPlatform: info.videoPlatform,
          videoCategory: info.videoCategory,
          dramaType: info.dramaType,
          relatedAlbumId: info.relatedAlbumId || '',
          playable: valid || current,
          isMain: seriesId === map.seriesIds[0] || seriesId === map.matchVideoId,
          order,
        };
        found.push(item);
        onUpdate?.(ordered());
        return item;
      });
      const items = probed.filter((item): item is DramaAdaptation => item != null);
      return items.sort((a, b) => Number(b.isMain) - Number(a.isMain) || a.order - b.order);
    })
    .catch(() => [] as DramaAdaptation[])
    .then((items) => {
      if (!items.length) bookCache.delete(cacheKey);
      return items;
    });
  bookCache.set(cacheKey, job);
  return job;
}

/** 从标题里抽「第二季 / 第3部 / Season 2」做角标；没有就返回空。 */
export function dramaSeasonLabel(title: string): string {
  const match = String(title || '').match(/(?:第[一二三四五六七八九十百零〇两\d]+[季部]|season\s*\d+|s\d+)/i);
  return match ? match[0].replace(/\s+/g, '') : '';
}

