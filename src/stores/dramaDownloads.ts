import { create } from 'zustand';
import * as api from '@/services/api';
import { patchAppState } from '@/services/appState';
import { toastError, toastOk } from '@/utils/toast';

export type DramaDownloadJobState =
  | 'queued'
  | 'downloading'
  | 'paused'
  | 'done'
  | 'error'
  | 'canceled';

export interface DramaDownloadEpisode {
  videoId: string;
  index: number;
  title: string;
}

export interface DramaDownloadJob {
  seriesId: string;
  title: string;
  cover: string;
  episodeCount: number;
  episodes: DramaDownloadEpisode[];
  downloadedIds: string[];
  total: number;
  done: number;
  failed: number;
  skipped: number;
  index: number;
  percent: number;
  overall: number;
  state: DramaDownloadJobState;
  message: string;
  error: string;
  startedAt: number;
  endedAt: number;
}

interface StartDramaDownloadInput {
  seriesId: string;
  title: string;
  cover: string;
  episodeCount: number;
  episodes: DramaDownloadEpisode[];
}

interface DramaDownloadsState {
  jobs: Record<string, DramaDownloadJob>;
  attention: number;
  start: (input: StartDramaDownloadInput) => Promise<void>;
  pause: (seriesId: string) => void;
  resume: (seriesId: string) => void;
  remove: (seriesId: string) => void;
  stop: (seriesId: string) => void;
}

const controllers = new Map<string, AbortController>();
const pausedIntents = new Set<string>();
const STATE_KEY = 'dramaDownloadJobs';

const saveJobs = (jobs: Record<string, DramaDownloadJob>) => {
  void patchAppState({ [STATE_KEY]: jobs });
};

export const isDramaJobActive = (job?: DramaDownloadJob) =>
  job?.state === 'queued' || job?.state === 'downloading';

const wait = (signal: AbortSignal, ms = 400) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('下载已停止', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('下载已停止', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });

const overallOf = (
  total: number,
  done: number,
  failed: number,
  skipped: number,
  activePercent: number,
) => {
  if (total <= 0) return 0;
  const completed = done + failed + skipped;
  const current = activePercent > 0 && activePercent < 100 ? activePercent / 100 : 0;
  return Math.min(100, Math.round(((completed + current) / total) * 100));
};

export const useDramaDownloads = create<DramaDownloadsState>((set, get) => ({
  jobs: {},
  attention: 0,

  start: async (input) => {
    const seriesId = input.seriesId.trim();
    if (!seriesId || input.episodes.length === 0) return;
    const current = get().jobs[seriesId];
    if (isDramaJobActive(current)) return;

    controllers.get(seriesId)?.abort();
    const controller = new AbortController();
    controllers.set(seriesId, controller);
    pausedIntents.delete(seriesId);
    const episodes = [...input.episodes].sort((a, b) => a.index - b.index);
    const startedAt = Date.now();
    const patch = (next: Partial<DramaDownloadJob>) => {
      const job = get().jobs[seriesId];
      if (!job) return;
      const jobs = { ...get().jobs, [seriesId]: { ...job, ...next } };
      set({ jobs });
      saveJobs(jobs);
    };
    set({
      attention: Date.now(),
      jobs: {
        ...get().jobs,
        [seriesId]: {
          seriesId,
          title: input.title || '短剧',
          cover: input.cover,
          episodeCount: input.episodeCount || episodes.length,
          episodes,
          downloadedIds: [],
          total: episodes.length,
          done: 0,
          failed: 0,
          skipped: 0,
          index: episodes[0].index,
          percent: 0,
          overall: 0,
          state: 'queued',
          message: '',
          error: '',
          startedAt,
          endedAt: 0,
        },
      },
    });
    saveJobs(get().jobs);

    let done = 0;
    let failed = 0;
    let skipped = 0;
    const failures: string[] = [];
    const downloaded: string[] = [];

    try {
      const checked = await api.dramaCached(episodes.map((episode) => episode.videoId));
      if (controller.signal.aborted) return;
      const cached = new Set(checked.items.filter((item) => item.cached).map((item) => item.videoId));
      const pending = episodes.filter((episode) => !cached.has(episode.videoId));
      skipped = episodes.length - pending.length;
      patch({
        state: 'downloading',
        skipped,
        index: pending[0]?.index ?? episodes[0].index,
        overall: overallOf(episodes.length, done, failed, skipped, 0),
      });

      for (const episode of pending) {
        if (controller.signal.aborted) break;
        patch({ index: episode.index, percent: 0 });
        try {
          let status = await api.dramaDownload(episode.videoId, {
            seriesId,
            title: input.title,
            cover: input.cover,
            episodeCount: input.episodeCount || episodes.length,
            index: episode.index,
          });
          while (status.state !== 'done' && status.state !== 'error') {
            if (controller.signal.aborted) break;
            const percent = Math.max(1, Math.min(99, status.percent || 0));
            patch({
              percent,
              overall: overallOf(episodes.length, done, failed, skipped, percent),
            });
            await wait(controller.signal);
            if (controller.signal.aborted) break;
            status = await api.dramaDownloadStatus(episode.videoId);
          }
          if (controller.signal.aborted) break;
          if (status.state === 'error') {
            throw new Error(status.error || '应用内下载失败');
          }
          if (status.state !== 'done') break;
          done += 1;
          downloaded.push(episode.videoId);
          patch({
            done,
            downloadedIds: [...downloaded],
            percent: 100,
            overall: overallOf(episodes.length, done, failed, skipped, 100),
          });
        } catch (error) {
          if (controller.signal.aborted) break;
          if (error instanceof DOMException && error.name === 'AbortError') break;
          failed += 1;
          const reason = error instanceof Error ? error.message : '未知错误';
          failures.push(`第 ${episode.index} 集：${reason}`);
          patch({
            failed,
            percent: 100,
            overall: overallOf(episodes.length, done, failed, skipped, 100),
          });
        }
      }

      if (controller.signal.aborted) {
        if (pausedIntents.has(seriesId)) {
          patch({
            state: 'paused',
            message: `已暂停，本次完成 ${done} 集`,
            overall: overallOf(episodes.length, done, failed, skipped, 100),
            endedAt: Date.now(),
          });
          return;
        }
        const message = `已停止后续下载，本次完成 ${done} 集`;
        patch({
          state: 'canceled',
          message,
          overall: overallOf(episodes.length, done, failed, skipped, 100),
          endedAt: Date.now(),
        });
        toastOk(message);
        return;
      }

      if (failed > 0) {
        const message = `下载结束：成功 ${done} 集，跳过 ${skipped} 集，失败 ${failed} 集。${failures.slice(0, 2).join('；')}`;
        patch({
          state: 'error',
          error: message,
          overall: overallOf(episodes.length, done, failed, skipped, 100),
          endedAt: Date.now(),
        });
        toastError(message);
      } else {
        const message = `下载完成：新增 ${done} 集${skipped ? `，跳过已下载 ${skipped} 集` : ''}`;
        patch({
          state: 'done',
          message,
          overall: 100,
          endedAt: Date.now(),
        });
        toastOk(message);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        const message = error instanceof Error ? error.message : '下载失败';
        patch({ state: 'error', error: message, endedAt: Date.now() });
        toastError(message);
      }
    } finally {
      if (controllers.get(seriesId) === controller) controllers.delete(seriesId);
    }
  },

  stop: (seriesId) => {
    pausedIntents.delete(seriesId);
    const controller = controllers.get(seriesId);
    if (!controller) return;
    controller.abort();
  },

  pause: (seriesId) => {
    const job = get().jobs[seriesId];
    if (!job || !isDramaJobActive(job)) return;
    pausedIntents.add(seriesId);
    const jobs = {
      ...get().jobs,
      [seriesId]: {
        ...job,
        state: 'paused' as const,
        message: '已暂停，可随时继续',
        endedAt: Date.now(),
      },
    };
    set({ jobs });
    saveJobs(jobs);
    controllers.get(seriesId)?.abort();
  },

  resume: (seriesId) => {
    const job = get().jobs[seriesId];
    if (!job || job.state !== 'paused') return;
    pausedIntents.delete(seriesId);
    void get().start({
      seriesId,
      title: job.title,
      cover: job.cover,
      episodeCount: job.episodeCount,
      episodes: job.episodes,
    });
  },

  remove: (seriesId) => {
    pausedIntents.delete(seriesId);
    controllers.get(seriesId)?.abort();
    controllers.delete(seriesId);
    const jobs = { ...get().jobs };
    delete jobs[seriesId];
    set({ jobs });
    saveJobs(jobs);
  },
}));
