import { create } from 'zustand';
import * as api from '@/services/api';
import { patchAppState } from '@/services/appState';
import { dramaOverallPercent, nextTransferSample, type TransferSample } from '@/services/downloadMetrics';
import type { DramaDownloadState } from '@/types';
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
  /** 下载清晰度：空字符串沿用默认档，其他为 1080p/720p/... */
  quality: string;
  downloadedIds: string[];
  failedIds: string[];
  total: number;
  done: number;
  failed: number;
  skipped: number;
  index: number;
  percent: number;
  overall: number;
  state: DramaDownloadJobState;
  stage: string;
  message: string;
  error: string;
  bytes: number;
  totalBytes: number;
  speedBps: number;
  etaSec: number;
  startedAt: number;
  endedAt: number;
}

interface StartDramaDownloadInput {
  seriesId: string;
  title: string;
  cover: string;
  episodeCount: number;
  episodes: DramaDownloadEpisode[];
  quality?: string;
}

interface DramaDownloadsState {
  jobs: Record<string, DramaDownloadJob>;
  attention: number;
  start: (input: StartDramaDownloadInput) => Promise<void>;
  pause: (seriesId: string) => void;
  resume: (seriesId: string) => void;
  retry: (seriesId: string) => void;
  remove: (seriesId: string) => void;
  stop: (seriesId: string) => void;
}

const controllers = new Map<string, AbortController>();
const pausedIntents = new Set<string>();
const samples = new Map<string, TransferSample>();
const STATE_KEY = 'dramaDownloadJobs';

const saveJobs = (jobs: Record<string, DramaDownloadJob>) => {
  void patchAppState({ [STATE_KEY]: jobs });
};

export const isDramaJobActive = (job?: DramaDownloadJob) =>
  job?.state === 'queued' || job?.state === 'downloading';

export const dramaJobNeedsRetry = (job?: DramaDownloadJob) =>
  !!job && (
    job.state === 'error'
    || job.state === 'canceled'
    || (job.state === 'done' && (job.failed > 0 || job.failedIds.length > 0))
  );

const wait = (signal: AbortSignal, ms = 500) =>
  new Promise<boolean>((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      resolve(false);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });

const clampPercent = (value: number) => {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
};

export function normalizeDramaDownloadJob(
  raw: Partial<DramaDownloadJob> & { seriesId: string },
): DramaDownloadJob {
  const episodes = Array.isArray(raw.episodes) ? raw.episodes : [];
  const downloadedIds = Array.isArray(raw.downloadedIds) ? raw.downloadedIds : [];
  return {
    seriesId: raw.seriesId,
    title: raw.title || '短剧',
    cover: raw.cover || '',
    episodeCount: Number(raw.episodeCount) || episodes.length,
    episodes,
    quality: typeof raw.quality === 'string' ? raw.quality : '',
    downloadedIds,
    failedIds: Array.isArray(raw.failedIds) ? raw.failedIds : [],
    total: Number(raw.total) || episodes.length,
    done: Number(raw.done) || downloadedIds.length || 0,
    failed: Number(raw.failed) || (Array.isArray(raw.failedIds) ? raw.failedIds.length : 0),
    skipped: Number(raw.skipped) || 0,
    index: Number(raw.index) || episodes[0]?.index || 0,
    percent: clampPercent(Number(raw.percent) || 0),
    overall: clampPercent(Number(raw.overall) || 0),
    state: raw.state === 'error' || raw.state === 'paused' || raw.state === 'done' || raw.state === 'canceled' || raw.state === 'queued'
      ? raw.state
      : 'downloading',
    stage: raw.stage || '',
    message: raw.message || '',
    error: raw.error || '',
    bytes: Math.max(0, Number(raw.bytes) || 0),
    totalBytes: Math.max(0, Number(raw.totalBytes) || 0),
    speedBps: 0,
    etaSec: 0,
    startedAt: Number(raw.startedAt) || Date.now(),
    endedAt: Number(raw.endedAt) || 0,
  };
}

export const useDramaDownloads = create<DramaDownloadsState>((set, get) => {
  const patch = (seriesId: string, next: Partial<DramaDownloadJob>, persist = true) => {
    const job = get().jobs[seriesId];
    if (!job) return;
    const jobs = { ...get().jobs, [seriesId]: { ...job, ...next } };
    set({ jobs });
    if (persist) saveJobs(jobs);
  };

  const cancelServerTasks = (job: DramaDownloadJob, ids?: string[]) => {
    const targets = ids || job.episodes
      .filter((episode) => !job.downloadedIds.includes(episode.videoId))
      .map((episode) => episode.videoId);
    targets.forEach((videoId) => {
      void api.dramaDownloadCancel(videoId, job.quality).catch(() => undefined);
    });
  };

  return {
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
      samples.delete(seriesId);

      const seen = new Set<string>();
      const episodes = [...input.episodes]
        .sort((a, b) => a.index - b.index)
        .filter((episode) => {
          if (!episode.videoId || seen.has(episode.videoId)) return false;
          seen.add(episode.videoId);
          return true;
        });
      if (!episodes.length) {
        controllers.delete(seriesId);
        return;
      }
      const quality = (input.quality || '').trim();
      const startedAt = Date.now();
      const title = input.title || '短剧';
      const initial: DramaDownloadJob = {
        seriesId,
        title,
        cover: input.cover,
        episodeCount: input.episodeCount || episodes.length,
        episodes,
        quality,
        downloadedIds: [],
        failedIds: [],
        total: episodes.length,
        done: 0,
        failed: 0,
        skipped: 0,
        index: episodes[0].index,
        percent: 0,
        overall: 0,
        state: 'queued',
        stage: 'queued',
        message: '',
        error: '',
        bytes: 0,
        totalBytes: 0,
        speedBps: 0,
        etaSec: 0,
        startedAt,
        endedAt: 0,
      };
      set((state) => ({
        attention: startedAt,
        jobs: { ...state.jobs, [seriesId]: initial },
      }));
      saveJobs(get().jobs);

      const episodeIds = episodes.map((episode) => episode.videoId);
      const completed = new Set<string>();
      const failed = new Set<string>();
      const failureReasons = new Map<string, string>();
      let skipped = 0;
      let skippedIds = new Set<string>();

      const buildUpdate = (
        statuses: Map<string, DramaDownloadState>,
      ): Partial<DramaDownloadJob> => {
        let currentIndex = 0;
        let currentPercent = 0;
        let currentStage = '';
        let percentSum = 0;
        let speedSum = 0;
        let bytesSum = 0;
        let totalBytesSum = 0;
        for (const episode of episodes) {
          const id = episode.videoId;
          if (completed.has(id) || skippedIds.has(id) || failed.has(id)) continue;
          const status = statuses.get(id);
          if (!currentIndex) currentIndex = episode.index;
          if (!status) continue;
          currentPercent = Math.max(currentPercent, clampPercent(status.percent || 0));
          if (!currentStage && status.stage) currentStage = status.stage;
          percentSum += clampPercent(status.percent || 0);
          speedSum += Math.max(0, status.speedBps || 0);
          bytesSum += Math.max(0, status.bytes || 0);
          totalBytesSum += Math.max(0, status.totalBytes || 0);
        }
        const terminal = completed.size + skipped + failed.size;
        const overall = dramaOverallPercent(terminal, percentSum, episodes.length);
        const sample = nextTransferSample(samples.get(seriesId), {
          progress: overall,
          speedBps: speedSum,
        });
        samples.set(seriesId, sample);
        return {
          downloadedIds: [...completed],
          failedIds: [...failed],
          done: completed.size,
          failed: failed.size,
          skipped,
          index: currentIndex || episodes[0].index,
          percent: currentPercent,
          stage: currentStage,
          overall,
          bytes: bytesSum,
          totalBytes: totalBytesSum,
          speedBps: sample.speedBps,
          etaSec: sample.etaSec,
        };
      };

      try {
        skippedIds = new Set();
        skipped = 0;
        patch(seriesId, {
          state: 'downloading',
          stage: 'checking',
          message: '正在检查本地缓存…',
          skipped: 0,
          overall: 0,
        });
        const cachedChunkSize = 120;
        for (let offset = 0; offset < episodeIds.length; offset += cachedChunkSize) {
          if (controller.signal.aborted) return;
          try {
            const checked = await api.dramaCached(
              episodeIds.slice(offset, offset + cachedChunkSize),
              quality,
            );
            if (controller.signal.aborted) return;
            const items = Array.isArray(checked?.items) ? checked.items : [];
            for (const item of items) {
              if (item?.cached && item.videoId) skippedIds.add(item.videoId);
            }
            skipped = skippedIds.size;
            if (skipped) {
              patch(seriesId, {
                skipped,
                overall: dramaOverallPercent(skipped, 0, episodes.length),
                message: `已发现 ${skipped} 集本地缓存`,
              });
            }
          } catch (error) {
            if (controller.signal.aborted) return;
            console.warn('检查短剧本地缓存失败，改由后端逐集跳过', error);
            break;
          }
        }
        const pending = episodes.filter((episode) => !skippedIds.has(episode.videoId));
        patch(seriesId, {
          state: 'downloading',
          stage: 'downloading',
          message: '',
          skipped,
          downloadedIds: [],
          failedIds: [],
          done: 0,
          failed: 0,
          index: pending[0]?.index ?? episodes[0].index,
          overall: dramaOverallPercent(skipped, 0, episodes.length),
        });
        if (!pending.length) {
          const message = `已下载：${skipped} 集都在本地`;
          patch(seriesId, { state: 'done', stage: 'done', overall: 100, percent: 100, message, endedAt: Date.now() });
          toastOk(message);
          return;
        }

        // 先把整批交给后端队列：后端会并行拉密文、再串行转码，不必前端一集一集等。
        let cursor = 0;
        const enqueueWorkers = Array.from({ length: Math.min(8, pending.length) }, async () => {
          while (!controller.signal.aborted) {
            const index = cursor;
            cursor += 1;
            if (index >= pending.length) break;
            const episode = pending[index];
            try {
              await api.dramaDownload(episode.videoId, {
                seriesId,
                title,
                cover: input.cover,
                episodeCount: input.episodeCount || episodes.length,
                index: episode.index,
                quality,
              });
            } catch (error) {
              if (controller.signal.aborted) break;
              failed.add(episode.videoId);
              failureReasons.set(episode.videoId, error instanceof Error ? error.message : '下载请求失败');
            }
          }
        });
        await Promise.all(enqueueWorkers);
        if (controller.signal.aborted) return;

        let statusMap = new Map<string, DramaDownloadState>();
        while (!controller.signal.aborted) {
          const remaining = pending.filter((episode) => (
            !completed.has(episode.videoId) && !failed.has(episode.videoId)
          ));
          if (!remaining.length) break;
          let statuses: DramaDownloadState[] = [];
          try {
            statuses = await api.dramaDownloadStatuses(
              remaining.map((episode) => episode.videoId),
              quality,
            );
          } catch {
            statuses = [];
          }
          if (controller.signal.aborted) break;
          statusMap = new Map(statuses.map((status) => [status.videoId, status]));
          for (const episode of remaining) {
            const status = statusMap.get(episode.videoId);
            if (!status) continue;
            if (status.state === 'done') {
              completed.add(episode.videoId);
              failed.delete(episode.videoId);
              failureReasons.delete(episode.videoId);
            } else if (status.state === 'error' || status.state === 'canceled') {
              failed.add(episode.videoId);
              failureReasons.set(episode.videoId, status.error || (status.state === 'canceled' ? '下载已取消' : '下载失败'));
            }
          }
          const next = buildUpdate(statusMap);
          patch(seriesId, { ...next, state: 'downloading' });
          if (!(await wait(controller.signal, 500))) break;
        }

        if (controller.signal.aborted) return;
        const finalUpdate = buildUpdate(statusMap);
        const pendingIdsToCancel = pending
          .filter((episode) => !completed.has(episode.videoId) && !failed.has(episode.videoId))
          .map((episode) => episode.videoId);
        if (pendingIdsToCancel.length) {
          pendingIdsToCancel.forEach((videoId) => {
            void api.dramaDownloadCancel(videoId, quality).catch(() => undefined);
          });
        }
        if (failed.size > 0) {
          const reasons = [...failureReasons.entries()]
            .slice(0, 2)
            .map(([videoId, reason]) => {
              const episode = episodes.find((item) => item.videoId === videoId);
              return `第 ${episode?.index ?? '?'} 集：${reason}`;
            });
          const message = `下载结束：成功 ${completed.size} 集，跳过 ${skipped} 集，失败 ${failed.size} 集${reasons.length ? `（${reasons.join('；')}）` : ''}`;
          patch(seriesId, {
            ...finalUpdate,
            state: 'error',
            stage: 'error',
            error: message,
            message: '',
            speedBps: 0,
            etaSec: 0,
            endedAt: Date.now(),
          });
          toastError(message);
        } else {
          const message = `下载完成：新增 ${completed.size} 集${skipped ? `，跳过已下载 ${skipped} 集` : ''}`;
          patch(seriesId, {
            ...finalUpdate,
            state: 'done',
            stage: 'done',
            percent: 100,
            overall: 100,
            speedBps: 0,
            etaSec: 0,
            message,
            error: '',
            endedAt: Date.now(),
          });
          toastOk(message);
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          const message = error instanceof Error ? error.message : '下载失败';
          patch(seriesId, {
            state: 'error',
            stage: 'error',
            error: message,
            speedBps: 0,
            etaSec: 0,
            endedAt: Date.now(),
          });
          toastError(message);
        }
      } finally {
        if (controller.signal.aborted) {
          const job = get().jobs[seriesId];
          if (job) {
            cancelServerTasks(job);
            if (pausedIntents.has(seriesId)) {
              patch(seriesId, {
                state: 'paused',
                stage: 'paused',
                message: `已暂停，本次完成 ${job.done} 集`,
                speedBps: 0,
                etaSec: 0,
                endedAt: Date.now(),
              });
            } else {
              const message = `已停止后续下载，本次完成 ${job.done} 集`;
              patch(seriesId, {
                state: 'canceled',
                stage: 'canceled',
                message,
                speedBps: 0,
                etaSec: 0,
                endedAt: Date.now(),
              });
              toastOk(message);
            }
          }
        }
        samples.delete(seriesId);
        if (controllers.get(seriesId) === controller) controllers.delete(seriesId);
      }
    },

    stop: (seriesId) => {
      pausedIntents.delete(seriesId);
      const job = get().jobs[seriesId];
      if (job) cancelServerTasks(job);
      controllers.get(seriesId)?.abort();
    },

    pause: (seriesId) => {
      const job = get().jobs[seriesId];
      if (!job || !isDramaJobActive(job)) return;
      pausedIntents.add(seriesId);
      cancelServerTasks(job);
      patch(seriesId, {
        state: 'paused',
        stage: 'paused',
        message: '已暂停，可随时继续',
        speedBps: 0,
        etaSec: 0,
        endedAt: Date.now(),
      });
      controllers.get(seriesId)?.abort();
    },

    resume: (seriesId) => {
      const job = get().jobs[seriesId];
      if (!job || isDramaJobActive(job)) return;
      if (job.state === 'done' && job.failed === 0 && job.failedIds.length === 0) return;
      pausedIntents.delete(seriesId);
      void get().start({
        seriesId,
        title: job.title,
        cover: job.cover,
        episodeCount: job.episodeCount,
        episodes: job.episodes,
        quality: job.quality,
      });
    },

    retry: (seriesId) => {
      get().resume(seriesId);
    },

    remove: (seriesId) => {
      pausedIntents.delete(seriesId);
      const job = get().jobs[seriesId];
      if (job) cancelServerTasks(job);
      controllers.get(seriesId)?.abort();
      controllers.delete(seriesId);
      samples.delete(seriesId);
      const jobs = { ...get().jobs };
      delete jobs[seriesId];
      set({ jobs });
      saveJobs(jobs);
    },
  };
});
