import { parseDramaTimePoint } from './dramaParse.ts';
import type { DramaTimePointMap } from '../types';

export interface DramaProbeInfo {
  title: string;
  episodeCount: number;
  contentType: number;
  videoPlatform: number;
  videoCategory: string;
  dramaType: string;
  playable: boolean;
  relatedNovelBookId: string;
  relatedAlbumId: string;
}

const KNOWN_CONTENT_TYPES = new Set([0, 1, 1002, 1004, 1007]);

export function isKnownDramaContentType(contentType: number): boolean {
  return KNOWN_CONTENT_TYPES.has(Number(contentType));
}

/**
 * 从 timepoint 响应提取待探活的剧 ID。
 *
 * video_cover_map 里混有「某剧第 N 章」的单集切片（contentType=1001），
 * 不能直接把 key 当剧；但真正的其他改编剧也只出现在这里，所以仍作为候选，
 * 统一探活后再按 contentType 和 related_novel_book_id 过滤。
 */
export function dramaAdaptationCandidates(raw: unknown, currentSeriesId = ''): string[] {
  const map: DramaTimePointMap = parseDramaTimePoint(raw);
  const out: string[] = [];
  const push = (value: string) => {
    const id = String(value || '').trim();
    if (id && !out.includes(id)) out.push(id);
  };
  for (const id of map.seriesIds) push(id);
  push(currentSeriesId);
  push(map.matchVideoId);
  const coverKeys = Object.keys(map.videoCover);
  const coverCounts = new Map<string, number>();
  for (const key of coverKeys) {
    const cover = map.videoCover[key];
    coverCounts.set(cover, (coverCounts.get(cover) || 0) + 1);
  }
  coverKeys.sort((a, b) => (coverCounts.get(map.videoCover[a]) || 0)
    - (coverCounts.get(map.videoCover[b]) || 0));
  const seenCovers = new Set<string>();
  for (const id of coverKeys) {
    const cover = map.videoCover[id] || '';
    const essential = map.seriesIds.includes(id) || id === currentSeriesId;
    if (!essential && cover && seenCovers.has(cover)) continue;
    if (cover) seenCovers.add(cover);
    push(id);
  }
  return out;
}

export function isPlayableAdaptation(info: DramaProbeInfo, bookId: string): boolean {
  const id = String(bookId || '').trim();
  if (!info.playable || !isKnownDramaContentType(info.contentType)) return false;
  // 候选已经来自这本原著的时间点/封面映射：只有探活明确指向另一本书才排除，
  // 不因上游没回 related_novel_book_id 就把同书其他改编剧丢掉。
  const related = String(info.relatedNovelBookId || '').trim();
  return !id || !related || related === id;
}
