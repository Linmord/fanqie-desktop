import type { DramaDownloadJob, DramaDownloadJobState } from '@/stores/dramaDownloads';
import type { AudioDownloadJob } from '@/stores/audioDownloads';
import type { OfflineDownloadJob } from '@/stores/offlineDownloads';

export type DownloadGroup = 'drama' | 'audio' | 'offline';

export interface DownloadRowBase {
  key: string;
  title: string;
  cover: string;
  startedAt: number;
  active: boolean;
  state: string;
}

export type DownloadRow =
  | (DownloadRowBase & { kind: 'drama'; job: DramaDownloadJob })
  | (DownloadRowBase & { kind: 'audio'; job: AudioDownloadJob })
  | (DownloadRowBase & { kind: 'offline'; job: OfflineDownloadJob });

export const DOWNLOAD_GROUP_LABEL: Record<DownloadGroup, string> = {
  drama: '短剧',
  audio: '听书',
  offline: '正文与漫画',
};

export const DOWNLOAD_GROUP_ORDER: DownloadGroup[] = ['drama', 'audio', 'offline'];

export function isRowActive(row: DownloadRow): boolean {
  if (row.kind === 'drama') return row.job.state === 'queued' || row.job.state === 'downloading';
  if (row.kind === 'audio') return row.job.state === 'queued' || row.job.state === 'downloading';
  return row.job.state === 'queued' || row.job.state === 'downloading';
}

export function buildDownloadRows(
  dramaJobs: Record<string, DramaDownloadJob>,
  audioJobs: Record<string, AudioDownloadJob>,
  offlineJobs: Record<string, OfflineDownloadJob>,
): DownloadRow[] {
  const rows: DownloadRow[] = [
    ...Object.values(dramaJobs).map((job) => ({
      kind: 'drama' as const,
      key: `drama:${job.seriesId}`,
      title: job.title || '短剧',
      cover: job.cover,
      startedAt: job.startedAt,
      active: job.state === 'queued' || job.state === 'downloading',
      state: job.state,
      job,
    })),
    ...Object.values(audioJobs).map((job) => ({
      kind: 'audio' as const,
      key: `audio:${job.key}`,
      title: job.bookTitle || job.bookId,
      cover: job.cover,
      startedAt: job.startedAt,
      active: job.state === 'queued' || job.state === 'downloading',
      state: job.state,
      job,
    })),
    ...Object.values(offlineJobs).map((job) => ({
      kind: 'offline' as const,
      key: `offline:${job.bookId}`,
      title: job.title || job.bookId,
      cover: job.cover,
      startedAt: job.startedAt,
      active: job.state === 'queued' || job.state === 'downloading',
      state: job.state,
      job,
    })),
  ];
  return rows.sort((a, b) => {
    const active = Number(b.active) - Number(a.active);
    if (active) return active;
    const errorA = a.state === 'error' ? 1 : 0;
    const errorB = b.state === 'error' ? 1 : 0;
    if (errorA !== errorB) return errorB - errorA;
    return b.startedAt - a.startedAt;
  });
}

export function rowProgress(row: DownloadRow): number {
  if (row.kind === 'drama') return Math.min(100, Math.max(0, row.job.overall || 0));
  if (row.kind === 'audio') return Math.min(100, Math.max(0, row.job.overall || 0));
  return Math.min(100, Math.max(0, row.job.percent || 0));
}

export function rowSpeedBps(row: DownloadRow): number {
  return row.active ? Math.max(0, row.job.speedBps || 0) : 0;
}

export function rowEtaSec(row: DownloadRow): number {
  return row.active ? Math.max(0, row.job.etaSec || 0) : 0;
}

export function rowCategoryLabel(row: DownloadRow): string {
  if (row.kind === 'drama') return '短剧';
  if (row.kind === 'audio') return row.job.scope === 'episodes' ? '听书 · 分集' : '听书';
  return row.job.comic ? '漫画' : '正文';
}

export function rowDetail(row: DownloadRow): string {
  if (row.kind === 'drama') {
    const job = row.job;
    if (job.state === 'queued') return '等待开始';
    if (job.state === 'downloading') {
      const stage = job.stage === 'h264'
        ? '转码 H.264'
        : job.stage === 'transcoding'
          ? '准备中'
          : job.stage === 'waiting_transcode'
            ? '等待准备'
            : job.stage === 'downloading'
              ? '下载中'
              : job.stage === 'checking'
                ? '检查缓存'
                : '处理中';
      return `${stage} · 第 ${job.index} 集 ${Math.round(job.percent || 0)}%${job.quality ? ` · ${job.quality}` : ''}`;
    }
    if (job.state === 'paused') return job.message || `已暂停 · 完成 ${job.done + job.skipped}/${job.total} 集`;
    if (job.state === 'error') return job.error || `失败 ${job.failed} 集`;
    if (job.state === 'canceled') return job.message || `已停止 · 完成 ${job.done + job.skipped}/${job.total} 集`;
    return job.message || `已完成 ${job.done + job.skipped}/${job.total} 集`;
  }
  if (row.kind === 'audio') {
    const job = row.job;
    const unit = job.scope === 'episodes' ? '集' : '章';
    if (job.state === 'queued') return '等待开始';
    if (job.state === 'downloading') {
      const stage = job.stage === 'download'
        ? '下载中'
        : job.stage === 'decrypt'
          ? '解密中'
          : job.stage === 'transcode'
            ? '转码中'
            : '准备中';
      return `${job.current || stage} · ${job.done}/${job.total} ${unit}${job.toneLabel ? ` · ${job.toneLabel}` : ''}`;
    }
    if (job.state === 'paused') return job.message || `已暂停 · 完成 ${job.done}/${job.total} ${unit}`;
    if (job.state === 'error') return job.error || `失败 ${job.failed} ${unit}`;
    if (job.state === 'canceled') return job.message || `已停止 · 完成 ${job.done}/${job.total} ${unit}`;
    return job.message || `已完成 ${job.done}/${job.total} ${unit}`;
  }
  const job = row.job;
  const unit = job.comic ? '话' : '章';
  const progress = `已缓存 ${job.cached}/${job.chapters || job.total} ${unit}`;
  if (job.state === 'queued') return `准备下载 · ${progress}`;
  if (job.state === 'downloading') {
    const images = job.comic && job.images > 0 ? ` · 图 ${job.imagesDone}/${job.images}` : '';
    const quality = job.comic && job.comicQuality === 'low' ? ' · 流畅' : '';
    return `${progress}${images}${quality}`;
  }
  if (job.state === 'canceled') return job.message || `${progress} · 已暂停`;
  if (job.state === 'error') return job.error || `下载失败 · ${progress}`;
  if (job.failed > 0 || job.missing > 0) return `${progress} · 缺失 ${Math.max(job.failed, job.missing)} ${unit}`;
  if (job.comic && job.images > 0) return `${progress} · 图 ${job.imagesDone}/${job.images}`;
  return job.message || `已完成 · ${progress}`;
}

export function rowNeedsRetry(row: DownloadRow): boolean {
  if (row.kind === 'drama') {
    return row.state === 'error' || row.state === 'canceled' || (row.state === 'done' && (row.job.failed > 0 || row.job.failedIds.length > 0));
  }
  if (row.kind === 'audio') {
    return row.state === 'error' || row.state === 'canceled' || (row.state === 'done' && row.job.failed > 0);
  }
  return row.state === 'error'
    || row.state === 'canceled'
    || ((row.state === 'done' || row.state === 'downloading') && (row.job.failed > 0 || row.job.missing > 0));
}

export function rowRetryCount(row: DownloadRow): number {
  if (row.kind === 'drama') return Math.max(row.job.failed, row.job.failedIds.length);
  if (row.kind === 'audio') return row.job.failed;
  return Math.max(row.job.failed, row.job.missing);
}

export function dramaStatusLabel(state: DramaDownloadJobState): string {
  switch (state) {
    case 'queued': return '排队中';
    case 'downloading': return '下载中';
    case 'paused': return '已暂停';
    case 'error': return '失败';
    case 'canceled': return '已停止';
    case 'done': return '已完成';
    default: return state;
  }
}
