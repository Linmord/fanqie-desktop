import type { DramaEpisode } from '@/types';

/** 选集面板里的「一季」：对应一部独立的短剧（一个 seriesId），集数来自该季自己的分集表。 */
export interface EpisodeSeason {
  seriesId: string;
  /** 角标文案，如「第一季」；无季号时为「第1季」这样兜底生成（见 seasonLabel） */
  label: string;
  title: string;
  cover?: string;
  episodes: DramaEpisode[];
  episodeCount: number;
}

/** 季列表至少 2 季才显示季条；单季 / 无分组时返回空，不占布局（任务要求 2）。 */
export function episodePanelSeasons(groupItems: Array<{ seriesId: string; label: string; title: string }> | null | undefined): Array<{ seriesId: string; label: string; title: string }> {
  if (!groupItems || groupItems.length < 2) return [];
  // 去重保序：同一 seriesId 只出现一次
  const seen = new Set<string>();
  const out: Array<{ seriesId: string; label: string; title: string }> = [];
  for (const item of groupItems) {
    const id = String(item.seriesId || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ seriesId: id, label: item.label || '', title: item.title || id });
  }
  return out.length >= 2 ? out : [];
}

/** 角标文案：优先 dramaSeasonLabel 的结果（如「第二季」），没有季号时兜底「第N季」（N 从 1 起）。 */
export function seasonLabelFor(item: { label: string }, index: number): string {
  const label = String(item.label || '').trim();
  if (label) return label;
  const n = Number.isFinite(index) ? Math.max(1, Math.floor(index) + 1) : 1;
  return `第${n}季`;
}

/** 当前季在季列表里的下标：优先按正在播放的 seriesId；找不到列表里就没有当前季（返回 -1）。
 *  面板关闭重开时用它回到「正在播的那一季」。 */
export function currentSeasonIndex(seasons: Array<{ seriesId: string }>, playingSeriesId: string): number {
  if (!seasons.length) return -1;
  if (!playingSeriesId) return 0;
  const idx = seasons.findIndex((s) => s.seriesId === playingSeriesId);
  return idx >= 0 ? idx : 0;
}

/** 选集下载勾选的键：按「剧 id + 集 id」记忆，切季不串。 */
export function downloadSelectionKey(seriesId: string, videoId: string): string {
  return `${String(seriesId || '').trim()}\u0001${String(videoId || '').trim()}`;
}

export function parseDownloadSelectionKey(key: string): { seriesId: string; videoId: string } | null {
  const at = String(key || '').indexOf('\u0001');
  if (at < 0) return null;
  return { seriesId: key.slice(0, at), videoId: key.slice(at + 1) };
}

/** 从一堆选集键里挑出属于某一季的集 videoId 集合（切回原季恢复勾选就靠它）。 */
export function selectedVideoIdsForSeason(
  selected: ReadonlySet<string> | Iterable<string>,
  seriesId: string,
): Set<string> {
  const sid = String(seriesId || '').trim();
  const out = new Set<string>();
  if (!sid) return out;
  for (const key of selected) {
    const parsed = parseDownloadSelectionKey(key);
    if (parsed && parsed.seriesId === sid && parsed.videoId) out.add(parsed.videoId);
  }
  return out;
}

/** 当前季实际可下载的已选集：只含当前季、未解锁、且 ID 在该季分集表里。
 *  切季后批量下载任务只包含当前季勾选的集（任务要求 3）。 */
export function downloadableSelectedEpisodes<T extends { videoId: string; needUnlock?: boolean }>(
  episodes: T[],
  selected: ReadonlySet<string>,
  seriesId: string,
): T[] {
  const ids = selectedVideoIdsForSeason(selected, seriesId);
  return (episodes || []).filter((ep) => !ep.needUnlock && ids.has(ep.videoId));
}

/** 切换季后给下载勾选带来的变化：把「全选」限定当前季、把「清空」限定当前季，
 *  不动其它季的勾选。纯逻辑，方便单测。 */
export function toggleDownloadSelection(
  selected: ReadonlySet<string>,
  seriesId: string,
  videoId: string,
): Set<string> {
  const next = new Set(selected);
  const key = downloadSelectionKey(seriesId, videoId);
  if (next.has(key)) next.delete(key);
  else if (String(seriesId || '').trim() && String(videoId || '').trim()) next.add(key);
  return next;
}

export function selectAllForSeason(
  episodes: Array<{ videoId: string; needUnlock?: boolean }>,
  seriesId: string,
  downloadedVideoIds: ReadonlySet<string>,
): Set<string> {
  const out = new Set<string>();
  for (const ep of episodes || []) {
    if (ep.needUnlock || !ep.videoId || downloadedVideoIds.has(ep.videoId)) continue;
    out.add(downloadSelectionKey(seriesId, ep.videoId));
  }
  return out;
}

export function clearSelectionForSeason(
  selected: ReadonlySet<string>,
  seriesId: string,
): Set<string> {
  const sid = String(seriesId || '').trim();
  const out = new Set<string>();
  for (const key of selected) {
    const parsed = parseDownloadSelectionKey(key);
    if (!parsed || parsed.seriesId !== sid) out.add(key);
  }
  return out;
}

/** 季条横向滚动的可用方向：只有该方向还藏着没显示的季时才亮左右指示器。
 *  edge 是「到头了」的容差（亚像素/圆角缩放），避免指示器闪烁。 */
export function seasonScrollHint(
  scrollLeft: number,
  clientWidth: number,
  scrollWidth: number,
  edge = 4,
): { canLeft: boolean; canRight: boolean } {
  const left = Number.isFinite(scrollLeft) ? Math.max(0, scrollLeft) : 0;
  const client = Number.isFinite(clientWidth) ? Math.max(0, clientWidth) : 0;
  const total = Number.isFinite(scrollWidth) ? Math.max(0, scrollWidth) : 0;
  return {
    canLeft: left > edge,
    canRight: left + client < total - edge,
  };
}

/** 点一下左右指示器滚多远：约一屏的 72%，至少一个胶囊宽，别一格一格挪。 */
export function seasonScrollStep(clientWidth: number, min = 120): number {
  const client = Number.isFinite(clientWidth) ? Math.max(0, clientWidth) : 0;
  return Math.max(min, Math.round(client * 0.72));
}

export type DownloadEpisodeState = 'cached' | 'failed' | 'downloading' | 'idle';

export function downloadEpisodeState(
  videoId: string,
  opts: {
    cached?: ReadonlySet<string>;
    failedIds?: readonly string[];
    downloadingIds?: readonly string[];
  },
): DownloadEpisodeState {
  const id = String(videoId || '');
  if (!id) return 'idle';
  if (opts.cached?.has(id)) return 'cached';
  if (opts.failedIds?.includes(id)) return 'failed';
  if (opts.downloadingIds?.includes(id)) return 'downloading';
  return 'idle';
}
