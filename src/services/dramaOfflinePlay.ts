/** 是否通过离线全剧入口打开短剧页（?offline=1；画中画窗口不参与）。 */
export function isOfflineDramaQuery(search: string): boolean {
  if (!search) return false;
  try {
    return new URLSearchParams(search).get('offline') === '1';
  } catch {
    return false;
  }
}

/** 离线内容卡片进入离线全剧播放。 */
export function offlineDramaPath(seriesId: string, fallbackId = ''): string {
  const id = seriesId || fallbackId;
  return id ? `/drama/${id}?offline=1` : '/drama';
}

/** 在线全剧尚未整季下载时，提示可改用离线全剧。 */
export function shouldHintOnlineSeriesOffline(
  offlineMode: boolean,
  dataOffline: boolean,
  downloadedCount: number,
  totalEpisodes: number,
): boolean {
  if (offlineMode || dataOffline || totalEpisodes <= 0) return false;
  return downloadedCount < totalEpisodes;
}
