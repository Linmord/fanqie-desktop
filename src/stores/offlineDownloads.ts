import { create } from 'zustand';
import * as api from '@/services/api';
import { patchAppState } from '@/services/appState';
import { nextTransferSample, type TransferSample } from '@/services/downloadMetrics';
import { normalizeComicQuality } from '@/services/downloadPrefs';
import type { ComicQuality, OfflineItem } from '@/types';
import { toastError } from '@/utils/toast';

export type OfflineDownloadState = 'queued' | 'downloading' | 'done' | 'error' | 'canceled';

export interface OfflineDownloadOptions {
  from?: string;
  to?: string;
  cover?: string;
  comicLayout?: 'all' | 'vertical';
  comicQuality?: ComicQuality;
}

export interface OfflineDownloadJob {
  bookId: string;
  title: string;
  cover: string;
  comic: boolean;
  comicLayout: 'all' | 'vertical' | '';
  comicQuality: ComicQuality;
  options: OfflineDownloadOptions;
  total: number;
  done: number;
  cached: number;
  failed: number;
  missing: number;
  images: number;
  imagesDone: number;
  chapters: number;
  percent: number;
  bytes: number;
  state: OfflineDownloadState;
  error: string;
  message: string;
  speedBps: number;
  etaSec: number;
  startedAt: number;
  updatedAt: number;
}

interface StartOfflineDownloadInput extends OfflineDownloadOptions {
  bookId: string;
  title: string;
  cover?: string;
  comicLayout?: 'all' | 'vertical';
  comicQuality?: ComicQuality;
  comic?: boolean;
}

interface OfflineDownloadsState {
  jobs: Record<string, OfflineDownloadJob>;
  attention: number;
  start: (input: StartOfflineDownloadInput) => Promise<OfflineDownloadJob | null>;
  cancel: (bookId: string) => Promise<void>;
  resume: (bookId: string) => Promise<void>;
  remove: (bookId: string) => Promise<void>;
  sync: () => Promise<void>;
}

const STATE_KEY = 'offlineDownloadJobs';
const samples = new Map<string, TransferSample>();
let timer: number | null = null;
let syncing = false;

const isActiveState = (state: string) => state === 'queued' || state === 'downloading';

export const isOfflineJobActive = (job?: OfflineDownloadJob) =>
  !!job && isActiveState(job.state);

export const offlineJobNeedsRetry = (job?: OfflineDownloadJob) =>
  !!job && (
    job.state === 'error'
    || job.state === 'canceled'
    || ((job.state === 'done' || job.state === 'downloading') && (job.failed > 0 || job.missing > 0))
  );

const saveJobs = (jobs: Record<string, OfflineDownloadJob>) => {
  void patchAppState({ [STATE_KEY]: jobs });
};

function normalizeJob(raw: Partial<OfflineDownloadJob> & { bookId: string }): OfflineDownloadJob {
  const state = raw.state === 'error' || raw.state === 'canceled' || raw.state === 'done' || raw.state === 'queued'
    ? raw.state
    : 'downloading';
  const quality = normalizeComicQuality(raw.comicQuality || raw.options?.comicQuality);
  return {
    bookId: raw.bookId,
    title: raw.title || raw.bookId,
    cover: raw.cover || '',
    comic: !!raw.comic,
    comicLayout: raw.comicLayout === 'all' || raw.comicLayout === 'vertical' ? raw.comicLayout : '',
    comicQuality: quality,
    options: {
      ...(raw.options || {}),
      cover: raw.options?.cover ?? raw.cover ?? '',
      comicLayout: raw.options?.comicLayout ?? (raw.comicLayout || undefined),
      comicQuality: quality,
    },
    total: Number(raw.total) || 0,
    done: Number(raw.done) || 0,
    cached: Number(raw.cached) || 0,
    failed: Number(raw.failed) || 0,
    missing: Number(raw.missing) || 0,
    images: Number(raw.images) || 0,
    imagesDone: Number(raw.imagesDone) || 0,
    chapters: Number(raw.chapters) || Number(raw.total) || 0,
    percent: Math.min(100, Math.max(0, Number(raw.percent) || 0)),
    bytes: Math.max(0, Number(raw.bytes) || 0),
    state,
    error: raw.error || '',
    message: raw.message || '',
    speedBps: 0,
    etaSec: 0,
    startedAt: Number(raw.startedAt) || Date.now(),
    updatedAt: Number(raw.updatedAt) || Number(raw.startedAt) || Date.now(),
  };
}

function jobFromItem(item: OfflineItem, prev?: OfflineDownloadJob): OfflineDownloadJob {
  const quality = normalizeComicQuality(item.comicQuality || prev?.comicQuality);
  const state: OfflineDownloadState = item.state === 'downloading'
    ? 'downloading'
    : item.state === 'error'
      ? 'error'
      : item.state === 'canceled'
        ? 'canceled'
        : 'done';
  const base: OfflineDownloadJob = {
    bookId: item.bookId,
    title: item.title || prev?.title || item.bookId,
    cover: item.cover || prev?.cover || '',
    comic: !!item.comic || !!prev?.comic,
    comicLayout: item.comicLayout === 'all' || item.comicLayout === 'vertical'
      ? item.comicLayout
      : (prev?.comicLayout || ''),
    comicQuality: quality,
    options: {
      ...(prev?.options || {}),
      cover: prev?.options?.cover ?? item.cover ?? '',
      comicLayout: prev?.options?.comicLayout ?? item.comicLayout ?? undefined,
      comicQuality: quality,
    },
    total: item.total || prev?.total || 0,
    done: item.done || 0,
    cached: item.cached ?? item.done ?? 0,
    failed: item.failed || 0,
    missing: item.missing || 0,
    images: item.images || 0,
    imagesDone: item.imagesDone || 0,
    chapters: item.chapters || prev?.chapters || 0,
    percent: Math.min(100, Math.max(0, item.percent || 0)),
    bytes: Math.max(0, item.bytes || 0),
    state,
    error: item.error || '',
    message: '',
    speedBps: 0,
    etaSec: 0,
    startedAt: item.startedAt || prev?.startedAt || Date.now(),
    updatedAt: item.updatedAt || Date.now(),
  };
  if (!prev) return base;
  // 服务端状态比本地旧时保留本地进度（刚点开始、服务端索引还没刷新）。
  if (prev.state === 'downloading' && state === 'canceled' && prev.updatedAt > base.updatedAt + 500) {
    return prev;
  }
  return base;
}

function applyTransfer(job: OfflineDownloadJob): OfflineDownloadJob {
  if (job.state !== 'downloading' && job.state !== 'queued') {
    samples.delete(job.bookId);
    return { ...job, speedBps: 0, etaSec: 0 };
  }
  const progress = job.chapters > 0
    ? Math.min(100, Math.max(0, (job.cached * 100) / job.chapters))
    : job.percent;
  const sample = nextTransferSample(samples.get(job.bookId), {
    bytes: job.bytes,
    progress,
  });
  samples.set(job.bookId, sample);
  return { ...job, speedBps: sample.speedBps, etaSec: sample.etaSec };
}

function hasActiveJobs(jobs: Record<string, OfflineDownloadJob>) {
  return Object.values(jobs).some((job) => isActiveState(job.state));
}

function ensurePolling() {
  if (timer != null || typeof window === 'undefined') return;
  timer = window.setInterval(() => {
    void (async () => {
      if (syncing) return;
      syncing = true;
      try {
        await useOfflineDownloads.getState().sync();
      } finally {
        syncing = false;
        if (!hasActiveJobs(useOfflineDownloads.getState().jobs) && timer != null) {
          window.clearInterval(timer);
          timer = null;
        }
      }
    })();
  }, 900);
}

function upsertJob(job: OfflineDownloadJob) {
  const jobs = { ...useOfflineDownloads.getState().jobs, [job.bookId]: applyTransfer(job) };
  useOfflineDownloads.setState({ jobs });
  saveJobs(jobs);
}

export const useOfflineDownloads = create<OfflineDownloadsState>((set, get) => ({
  jobs: {},
  attention: 0,

  start: async (input) => {
    const bookId = input.bookId.trim();
    if (!bookId) return null;
    const current = get().jobs[bookId];
    if (isOfflineJobActive(current)) return current || null;
    const comicQuality = normalizeComicQuality(input.comicQuality);
    const opts: OfflineDownloadOptions = {
      ...(input.from ? { from: input.from } : {}),
      ...(input.to ? { to: input.to } : {}),
      cover: input.cover || '',
      ...(input.comicLayout ? { comicLayout: input.comicLayout } : {}),
      comicQuality,
    };
    const now = Date.now();
    const queued: OfflineDownloadJob = {
      bookId,
      title: input.title || bookId,
      cover: input.cover || '',
      comic: !!input.comic,
      comicLayout: input.comicLayout || '',
      comicQuality,
      options: opts,
      total: current?.total || 0,
      done: current?.done || 0,
      cached: current?.cached || 0,
      failed: 0,
      missing: 0,
      images: current?.images || 0,
      imagesDone: current?.imagesDone || 0,
      chapters: current?.chapters || 0,
      percent: current?.percent || 0,
      bytes: current?.bytes || 0,
      state: 'queued',
      error: '',
      message: '准备下载…',
      speedBps: 0,
      etaSec: 0,
      startedAt: now,
      updatedAt: now,
    };
    samples.delete(bookId);
    set((state) => ({
      attention: now,
      jobs: { ...state.jobs, [bookId]: queued },
    }));
    saveJobs(get().jobs);
    ensurePolling();
    try {
      const item = await api.offlineDownload(bookId, input.title, opts);
      const job = applyTransfer(jobFromItem(item, queued));
      upsertJob(job);
      ensurePolling();
      return job;
    } catch (err) {
      const message = err instanceof Error ? err.message : '开始下载失败';
      const prev = get().jobs[bookId] || queued;
      upsertJob({
        ...prev,
        state: 'error',
        error: message,
        message: '',
        speedBps: 0,
        etaSec: 0,
        updatedAt: Date.now(),
      });
      toastError(message);
      return null;
    }
  },

  cancel: async (bookId) => {
    try {
      const item = await api.offlineCancel(bookId);
      const prev = get().jobs[bookId];
      const job = applyTransfer(jobFromItem(item, prev));
      upsertJob({ ...job, state: 'canceled', message: '已暂停，可继续下载', speedBps: 0, etaSec: 0 });
    } catch (err) {
      toastError(err, '暂停下载失败');
    }
  },

  resume: async (bookId) => {
    const job = get().jobs[bookId];
    if (!job || isOfflineJobActive(job)) return;
    await get().start({
      bookId: job.bookId,
      title: job.title,
      cover: job.options.cover || job.cover,
      comic: job.comic,
      comicLayout: job.options.comicLayout || (job.comicLayout || undefined),
      comicQuality: job.options.comicQuality || job.comicQuality,
      from: job.options.from,
      to: job.options.to,
    });
  },

  remove: async (bookId) => {
    try {
      await api.offlineRemove(bookId);
      samples.delete(bookId);
      const jobs = { ...get().jobs };
      delete jobs[bookId];
      set({ jobs });
      saveJobs(jobs);
    } catch (err) {
      toastError(err, '移除下载任务失败');
    }
  },

  sync: async () => {
    if (!api.canOffline) return;
    try {
      const list = await api.offlineList();
      const local = get().jobs;
      const next: Record<string, OfflineDownloadJob> = { ...local };
      for (const item of list) {
        if (item.drama || item.cachedOnly || !item.bookId) continue;
        const prev = local[item.bookId];
        if (prev && isOfflineJobActive(prev) && prev.state === 'queued' && prev.updatedAt > (item.updatedAt || 0) + 1000) {
          continue;
        }
        next[item.bookId] = applyTransfer(jobFromItem(item, prev));
      }
      // 服务端已经删掉、本地也非活动的任务一并清掉
      const serverIds = new Set(
        list.filter((item) => !item.drama && !item.cachedOnly).map((item) => item.bookId),
      );
      for (const [bookId, job] of Object.entries(next)) {
        if (!serverIds.has(bookId) && !isOfflineJobActive(job) && job.state !== 'queued') {
          delete next[bookId];
        }
      }
      set({ jobs: next });
      if (Object.keys(next).length) saveJobs(next);
      if (hasActiveJobs(next)) ensurePolling();
    } catch {
      // 断网或服务重启时保留本地任务列表，稍后轮询会自动重试
    }
  },
}));

export function restoreOfflineDownloadJobs(raw: unknown): string[] {
  const resumeIds: string[] = [];
  if (!raw || typeof raw !== 'object') return resumeIds;
  const jobs: Record<string, OfflineDownloadJob> = {};
  for (const [bookId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue;
    const job = normalizeJob({ ...(value as Partial<OfflineDownloadJob>), bookId });
    if (isOfflineJobActive(job)) {
      jobs[bookId] = {
        ...job,
        state: 'canceled',
        message: '上次下载被中断，可继续下载',
        speedBps: 0,
        etaSec: 0,
      };
      resumeIds.push(bookId);
    } else {
      jobs[bookId] = job;
    }
  }
  if (Object.keys(jobs).length) {
    useOfflineDownloads.setState((state) => ({
      jobs: { ...jobs, ...state.jobs },
      attention: Date.now(),
    }));
  }
  if (hasActiveJobs(jobs)) ensurePolling();
  return resumeIds;
}
