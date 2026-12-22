import { create } from 'zustand';
import * as api from '@/services/api';
import { rememberAudioDownload } from '@/services/audioLocal';
import { patchAppState } from '@/services/appState';
import {
  createUnitPace,
  estimateUnitEta,
  nextTransferSample,
  recordUnitDuration,
  type TransferSample,
  type UnitPace,
} from '@/services/downloadMetrics';
import { toastError, toastOk } from '@/utils/toast';

export type AudioDownloadState =
  | 'queued'
  | 'downloading'
  | 'paused'
  | 'done'
  | 'error'
  | 'canceled';

export interface AudioDownloadChapter {
  id: string;
  title: string;
  index: number;
}

export interface AudioDownloadJob {
  key: string;
  bookId: string;
  bookTitle: string;
  cover: string;
  toneKey: string;
  toneLabel: string;
  toneKind: string;
  abookId: string;
  /** episodes=直接下载有声分集；chapters=按小说章节解析主播音频 */
  scope?: 'chapters' | 'episodes';
  chapters: AudioDownloadChapter[];
  chapterCount: number;
  nextIndex: number;
  total: number;
  done: number;
  failed: number;
  completedIndexes: number[];
  failedIndexes: number[];
  current: string;
  percent: number;
  overall: number;
  state: AudioDownloadState;
  stage: string;
  message: string;
  error: string;
  bytes: number;
  totalBytes: number;
  speedBps: number;
  etaSec: number;
  /** 主播口播稿/字幕未缓存的集数；文稿制作中单独计数，不当作失败 */
  narrationPending: number;
  narrationFailed: number;
  startedAt: number;
  endedAt: number;
}

interface StartAudioDownloadInput {
  bookId: string;
  bookTitle: string;
  cover: string;
  toneKey: string;
  toneLabel: string;
  toneKind: string;
  abookId: string;
  scope?: 'chapters' | 'episodes';
  chapters: AudioDownloadChapter[];
  chapterCount: number;
}

interface AudioDownloadsState {
  jobs: Record<string, AudioDownloadJob>;
  attention: number;
  start: (input: StartAudioDownloadInput) => void;
  pause: (key: string) => void;
  resume: (key: string) => void;
  retryFailed: (key: string) => void;
  stop: (key: string) => void;
  remove: (key: string) => void;
}

export const audioJobKey = (bookId: string, toneKey: string) => `${bookId}:${toneKey}`;

export const isAudioJobActive = (job?: AudioDownloadJob) =>
  job?.state === 'queued' || job?.state === 'downloading';

export const audioJobNeedsRetry = (job?: AudioDownloadJob) =>
  !!job && (
    job.state === 'error'
    || job.state === 'canceled'
    || (job.state === 'done' && job.failed > 0)
  );

interface RunFlag {
  aborted: boolean;
}

const runs = new Map<string, RunFlag>();
const pausedIntents = new Set<string>();
const samples = new Map<string, TransferSample>();
const STATE_KEY = 'audioDownloadJobs';

const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

const primeAudio = async (itemId: string, tone: number, stopped: () => boolean) => {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (stopped()) return;
    try {
      await api.audioPlayInfo(itemId, tone);
      return;
    } catch (err) {
      lastError = err;
      if (attempt < 2) await sleep(1200 * (attempt + 1));
    }
  }
  throw lastError instanceof Error ? lastError : new Error('获取音频播放信息失败');
};

const clampPercent = (value: number) => {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
};

const textNote = (pending: number, failed: number) => {
  const notes: string[] = [];
  if (pending) notes.push(`${pending} 集文稿制作中`);
  if (failed) notes.push(`${failed} 集口播稿/字幕未缓存`);
  return notes.length ? `（${notes.join('，')}）` : '';
};

type WaitResult = 'done' | 'error' | 'stopped';

interface AudioProgressPayload {
  stage?: string;
  done?: number;
  total?: number;
  percent?: number;
  bytes?: number;
  bytesTotal?: number;
}

/** 等服务器把某一章音频准备好；缓存命中时 /audio-progress 直接返回 done。 */
const waitAudioReady = async (
  itemId: string,
  tone: string,
  stopped: () => boolean,
  onProgress: (progress: AudioProgressPayload) => void,
): Promise<WaitResult> => {
  const deadline = Date.now() + 600_000;
  while (Date.now() < deadline) {
    if (stopped()) return 'stopped';
    try {
      const r = await fetch(
        `/audio-progress?item=${encodeURIComponent(itemId)}&tone=${encodeURIComponent(tone)}`,
        { cache: 'no-store' },
      );
      if (r.ok) {
        const p = (await r.json()) as AudioProgressPayload;
        onProgress(p);
        if (p.stage === 'error') return 'error';
        if (p.stage === 'done' || (typeof p.percent === 'number' && p.percent >= 100)) return 'done';
      }
    } catch {
      /* 进度拿不到就继续等 */
    }
    await sleep(600);
  }
  return 'error';
};

export function normalizeAudioDownloadJob(
  raw: Partial<AudioDownloadJob> & { key: string },
): AudioDownloadJob {
  const chapters = Array.isArray(raw.chapters) ? raw.chapters : [];
  let completedIndexes = Array.isArray(raw.completedIndexes) ? raw.completedIndexes : [];
  if (!Array.isArray(raw.completedIndexes) && chapters.length) {
    const done = Math.max(0, (Number(raw.done) || 0) - (Number(raw.failed) || 0));
    completedIndexes = Array.from({ length: Math.min(done, chapters.length) }, (_, i) => i);
  }
  const failedIndexes = Array.isArray(raw.failedIndexes) ? raw.failedIndexes : [];
  const state = raw.state === 'error' || raw.state === 'paused' || raw.state === 'done' || raw.state === 'canceled' || raw.state === 'queued'
    ? raw.state
    : 'downloading';
  return {
    key: raw.key,
    bookId: raw.bookId || '',
    bookTitle: raw.bookTitle || raw.bookId || '',
    cover: raw.cover || '',
    toneKey: raw.toneKey || '',
    toneLabel: raw.toneLabel || raw.toneKey || '',
    toneKind: raw.toneKind || '',
    abookId: raw.abookId || '',
    scope: raw.scope || 'chapters',
    chapters,
    chapterCount: Number(raw.chapterCount) || chapters.length,
    nextIndex: Number(raw.nextIndex) || 0,
    total: Number(raw.total) || chapters.length,
    done: completedIndexes.length,
    failed: failedIndexes.length,
    completedIndexes,
    failedIndexes,
    current: raw.current || '',
    percent: clampPercent(Number(raw.percent) || 0),
    overall: clampPercent(Number(raw.overall) || 0),
    state,
    stage: raw.stage || '',
    message: raw.message || '',
    error: raw.error || '',
    bytes: Math.max(0, Number(raw.bytes) || 0),
    totalBytes: Math.max(0, Number(raw.totalBytes) || 0),
    speedBps: 0,
    etaSec: 0,
    narrationPending: Number(raw.narrationPending) || 0,
    narrationFailed: Number(raw.narrationFailed) || 0,
    startedAt: Number(raw.startedAt) || Date.now(),
    endedAt: Number(raw.endedAt) || 0,
  };
}

export const useAudioDownloads = create<AudioDownloadsState>((set, get) => {
  const patch = (key: string, next: Partial<AudioDownloadJob>) => {
    const job = get().jobs[key];
    if (!job) return;
    const jobs = { ...get().jobs, [key]: { ...job, ...next } };
    set({ jobs });
    void patchAppState({ [STATE_KEY]: jobs });
  };

  const run = async (key: string, targetsArg?: number[]) => {
    const flag = runs.get(key);
    const job = get().jobs[key];
    if (!flag || !job) return;
    const completed = new Set(job.completedIndexes);
    const failed = new Set(job.failedIndexes);
    let narrationPending = job.narrationPending || 0;
    let narrationFailed = job.narrationFailed || 0;
    let bytesDone = Math.max(0, job.bytes || 0);
    let lastSample = samples.get(key);
    const targets = (targetsArg || job.chapters.map((_, index) => index))
      .filter((index) => index >= 0 && index < job.chapters.length)
      .sort((a, b) => a - b);
    let pace: UnitPace = createUnitPace();
    const remainingUnits = () => targets.reduce(
      (count, index) => count + (completed.has(index) || failed.has(index) ? 0 : 1),
      0,
    );
    const unit = job.scope === 'episodes' ? '集' : '章';
    const overallExact = (activePercent: number) => {
      if (!job.total) return 0;
      const terminal = completed.size + failed.size;
      const active = activePercent > 0 && activePercent < 100 ? activePercent / 100 : 0;
      return Math.min(100, ((terminal + active) / job.total) * 100);
    };
    const overall = (activePercent: number) => Math.round(overallExact(activePercent));

    patch(key, { state: 'downloading', message: '', error: '', speedBps: 0, etaSec: 0 });

    for (const index of targets) {
      if (flag.aborted) break;
      if (completed.has(index)) continue;
      const chapter = job.chapters[index];
      if (!chapter) continue;
      failed.delete(index);
      patch(key, {
        current: chapter.title,
        nextIndex: index,
        percent: 0,
        stage: '',
        failed: failed.size,
        completedIndexes: [...completed],
        failedIndexes: [...failed],
      });

      let activeBytes = 0;
      let activeTotal = 0;
      const unitStartedAt = Date.now();
      const noteProgress = (p: AudioProgressPayload) => {
        const done = Math.max(0, Number(p.done) || 0);
        const total = Math.max(done, Number(p.total) || 0);
        const reportedBytes = typeof p.bytes === 'number' && Number.isFinite(p.bytes)
          ? Math.max(0, p.bytes)
          : p.stage === 'download'
            ? done
            : activeBytes;
        const reportedTotal = typeof p.bytesTotal === 'number' && Number.isFinite(p.bytesTotal)
          ? Math.max(reportedBytes, p.bytesTotal)
          : p.stage === 'download'
            ? Math.max(reportedBytes, total)
            : activeTotal;
        activeBytes = Math.max(activeBytes, reportedBytes);
        activeTotal = Math.max(activeTotal, reportedTotal);
        const percent = typeof p.percent === 'number' && p.percent >= 0
          ? clampPercent(p.percent)
          : clampPercent(Number(job.percent) || 0);
        const bytes = bytesDone + activeBytes;
        lastSample = nextTransferSample(lastSample, {
          bytes,
          totalBytes: bytes,
          progress: overallExact(percent),
        });
        samples.set(key, lastSample);
        patch(key, {
          percent,
          stage: p.stage || '',
          bytes,
          totalBytes: Math.max(bytesDone + activeTotal, bytes),
          speedBps: lastSample.speedBps,
          etaSec: estimateUnitEta(pace, remainingUnits(), percent / 100),
          overall: overall(percent),
        });
      };

      try {
        let cacheItemId = chapter.id;
        let cacheTone = job.toneKey;
        if (job.scope === 'episodes') {
          cacheTone = '0';
          await primeAudio(chapter.id, 0, () => flag.aborted);
          if (flag.aborted) break;
          if (job.abookId) {
            const text = await api.cacheNarrationText(job.abookId, chapter.id).catch(() => undefined);
            if (text) {
              if (text.pending) narrationPending += 1;
              else if (text.script === false || text.cues === false) narrationFailed += 1;
            } else {
              narrationFailed += 1;
            }
          }
        } else if (job.toneKind === 'narrator') {
          if (!job.abookId) throw new Error('主播音色缺少有声书 id');
          const narration = await api.audioNarration(job.bookId, chapter.id, job.abookId);
          cacheTone = '0';
          const episodeIds = (narration.segments || [])
            .map((segment) => segment.itemId)
            .filter((id): id is string => !!id);
          if (!episodeIds.length && narration.audioItemId) episodeIds.push(narration.audioItemId);
          if (!episodeIds.length) throw new Error('没有找到这一章的主播音轨');
          let stopped = false;
          for (const episodeId of episodeIds) {
            await primeAudio(episodeId, 0, () => flag.aborted);
            if (flag.aborted) {
              stopped = true;
              break;
            }
            const state = await waitAudioReady(
              episodeId,
              cacheTone,
              () => flag.aborted,
              noteProgress,
            );
            if (state === 'stopped') {
              stopped = true;
              break;
            }
            if (state !== 'done') throw new Error('音频准备超时');
            bytesDone += activeBytes;
            if (job.abookId) {
              const text = await api.cacheNarrationText(job.abookId, episodeId).catch(() => undefined);
              if (text) {
                if (text.pending) narrationPending += 1;
                else if (text.script === false || text.cues === false) narrationFailed += 1;
              } else {
                narrationFailed += 1;
              }
            }
          }
          if (stopped || flag.aborted) break;
        } else {
          const toneNumber = Number(job.toneKey);
          if (!Number.isFinite(toneNumber)) throw new Error('AI 音色 id 不合法');
          await primeAudio(chapter.id, toneNumber, () => flag.aborted);
        }
        if (flag.aborted) break;

        if (job.scope !== 'episodes' && job.toneKind !== 'narrator') {
          const state = await waitAudioReady(
            cacheItemId,
            cacheTone,
            () => flag.aborted,
            noteProgress,
          );
          if (state === 'stopped') break;
          if (state !== 'done') throw new Error('音频准备超时');
          bytesDone += activeBytes;
        } else if (job.scope === 'episodes') {
          const state = await waitAudioReady(
            cacheItemId,
            cacheTone,
            () => flag.aborted,
            noteProgress,
          );
          if (state === 'stopped') break;
          if (state !== 'done') throw new Error('音频准备超时');
          bytesDone += activeBytes;
        }
        if (flag.aborted) break;
        rememberAudioDownload({
          bookId: job.bookId,
          bookTitle: job.bookTitle,
          chapterId: chapter.id,
          chapterTitle: chapter.title,
          chapterIndex: chapter.index,
          chapters: job.chapterCount,
          scope: job.scope || 'chapters',
          abookId: job.abookId,
          toneKey: job.toneKey,
          toneLabel: job.toneLabel,
        });
        completed.add(index);
        failed.delete(index);
      } catch {
        if (flag.aborted) break;
        failed.add(index);
      }

      const nextUnfinished = job.chapters.findIndex((_, i) => !completed.has(i) && !failed.has(i));
      const progress = overall(0);
      if (!flag.aborted) {
        pace = recordUnitDuration(pace, (Date.now() - unitStartedAt) / 1000);
      }
      lastSample = nextTransferSample(lastSample, {
        bytes: bytesDone,
        totalBytes: bytesDone,
        progress,
      });
      samples.set(key, lastSample);
      patch(key, {
        done: completed.size,
        failed: failed.size,
        completedIndexes: [...completed],
        failedIndexes: [...failed],
        nextIndex: nextUnfinished >= 0 ? nextUnfinished : index + 1,
        current: '',
        percent: 0,
        stage: '',
        bytes: bytesDone,
        totalBytes: bytesDone,
        overall: progress,
        speedBps: flag.aborted ? 0 : lastSample.speedBps,
        etaSec: flag.aborted ? 0 : estimateUnitEta(pace, remainingUnits(), 0),
        narrationPending,
        narrationFailed,
      });
    }

    if (runs.get(key) !== flag) return;
    runs.delete(key);

    if (flag.aborted) {
      if (pausedIntents.has(key)) {
        patch(key, {
          state: 'paused',
          current: '',
          percent: 0,
          stage: '',
          overall: overall(0),
          speedBps: 0,
          etaSec: 0,
          message: `已暂停，本次完成 ${completed.size} ${unit}`,
          endedAt: Date.now(),
        });
        return;
      }
      const message = `已停止：本次完成 ${completed.size} ${unit}${failed.size ? `，失败 ${failed.size} ${unit}` : ''}${textNote(narrationPending, narrationFailed)}`;
      patch(key, {
        state: 'canceled',
        current: '',
        percent: 0,
        stage: '',
        overall: overall(0),
        speedBps: 0,
        etaSec: 0,
        message,
        endedAt: Date.now(),
      });
      toastOk(message);
      return;
    }

    if (failed.size > 0) {
      const message = `听书缓存结束：成功 ${completed.size} ${unit}，失败 ${failed.size} ${unit}${textNote(narrationPending, narrationFailed)}`;
      patch(key, {
        state: 'error',
        current: '',
        percent: 0,
        stage: '',
        overall: overall(0),
        speedBps: 0,
        etaSec: 0,
        error: message,
        endedAt: Date.now(),
      });
      toastError(message);
    } else {
      const message = `已缓存 ${completed.size} ${unit}听书音频${textNote(narrationPending, narrationFailed)}`;
      patch(key, {
        state: 'done',
        current: '',
        percent: 0,
        stage: '',
        overall: 100,
        speedBps: 0,
        etaSec: 0,
        message,
        endedAt: Date.now(),
      });
      toastOk(message);
    }
  };

  return {
    jobs: {},
    attention: 0,

    start: (input) => {
      if (!api.canAudioCache || !input.chapters.length) return;
      const key = audioJobKey(input.bookId, input.toneKey);
      if (isAudioJobActive(get().jobs[key])) return;
      const previous = runs.get(key);
      if (previous) previous.aborted = true;
      const flag: RunFlag = { aborted: false };
      runs.set(key, flag);
      pausedIntents.delete(key);
      samples.delete(key);
      const now = Date.now();
      set((state) => ({
        attention: now,
        jobs: {
          ...state.jobs,
          [key]: {
            key,
            bookId: input.bookId,
            bookTitle: input.bookTitle || input.bookId,
            cover: input.cover,
            toneKey: input.toneKey,
            toneLabel: input.toneLabel || input.toneKey,
            toneKind: input.toneKind,
            abookId: input.abookId,
            scope: input.scope || 'chapters',
            chapters: input.chapters,
            chapterCount: input.chapterCount || input.chapters.length,
            nextIndex: 0,
            total: input.chapters.length,
            done: 0,
            failed: 0,
            completedIndexes: [],
            failedIndexes: [],
            narrationPending: 0,
            narrationFailed: 0,
            current: '',
            percent: 0,
            overall: 0,
            state: 'queued',
            stage: '',
            message: '',
            error: '',
            bytes: 0,
            totalBytes: 0,
            speedBps: 0,
            etaSec: 0,
            startedAt: now,
            endedAt: 0,
          },
        },
      }));
      void patchAppState({ [STATE_KEY]: get().jobs });
      void run(key);
    },

    pause: (key) => {
      const job = get().jobs[key];
      if (!job || !isAudioJobActive(job)) return;
      pausedIntents.add(key);
      patch(key, {
        state: 'paused',
        message: '已暂停，可随时继续',
        current: '',
        percent: 0,
        stage: '',
        speedBps: 0,
        etaSec: 0,
      });
      const flag = runs.get(key);
      if (flag) flag.aborted = true;
    },

    resume: (key) => {
      const job = get().jobs[key];
      if (!job || isAudioJobActive(job)) return;
      if (job.state === 'done' && job.failed === 0) return;
      pausedIntents.delete(key);
      const flag: RunFlag = { aborted: false };
      runs.set(key, flag);
      const targets = job.chapters
        .map((_, index) => index)
        .filter((index) => !job.completedIndexes.includes(index));
      void run(key, targets);
    },

    retryFailed: (key) => {
      const job = get().jobs[key];
      if (!job || isAudioJobActive(job)) return;
      pausedIntents.delete(key);
      const flag: RunFlag = { aborted: false };
      runs.set(key, flag);
      const targets = job.chapters
        .map((_, index) => index)
        .filter((index) => !job.completedIndexes.includes(index));
      void run(key, targets);
    },

    stop: (key) => {
      pausedIntents.delete(key);
      const flag = runs.get(key);
      if (flag) flag.aborted = true;
    },

    remove: (key) => {
      pausedIntents.delete(key);
      const flag = runs.get(key);
      if (flag) flag.aborted = true;
      runs.delete(key);
      samples.delete(key);
      const jobs = { ...get().jobs };
      delete jobs[key];
      set({ jobs });
      void patchAppState({ [STATE_KEY]: jobs });
    },
  };
});
