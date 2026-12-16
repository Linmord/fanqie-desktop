import { create } from 'zustand';
import * as api from '@/services/api';
import { rememberAudioDownload } from '@/services/audioLocal';
import { patchAppState } from '@/services/appState';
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
  /** episodes=直接下载有声分集；chapters=按小说章解析主播音频 */
  scope?: 'chapters' | 'episodes';
  chapters: AudioDownloadChapter[];
  chapterCount: number;
  nextIndex: number;
  total: number;
  done: number;
  failed: number;
  current: string;
  percent: number;
  overall: number;
  state: AudioDownloadState;
  message: string;
  error: string;
  /** 主播口播稿/字幕未缓存的集数；文稿制作中单独计数，不当成失败 */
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
  stop: (key: string) => void;
  remove: (key: string) => void;
}

export const audioJobKey = (bookId: string, toneKey: string) => `${bookId}:${toneKey}`;

export const isAudioJobActive = (job?: AudioDownloadJob) =>
  job?.state === 'queued' || job?.state === 'downloading';

interface RunFlag {
  aborted: boolean;
}

const runs = new Map<string, RunFlag>();
const pausedIntents = new Set<string>();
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

const overallOf = (total: number, done: number, failed: number, activePercent: number) => {
  if (total <= 0) return 0;
  const completed = done + failed;
  const current = activePercent > 0 && activePercent < 100 ? activePercent / 100 : 0;
  return Math.min(100, Math.round(((completed + current) / total) * 100));
};

const textNote = (pending: number, failed: number) => {
  const notes: string[] = [];
  if (pending) notes.push(`${pending} 集文稿制作中`);
  if (failed) notes.push(`${failed} 集口播稿/字幕未缓存`);
  return notes.length ? `，${notes.join('，')}` : '';
};

type WaitResult = 'done' | 'error' | 'stopped';

/** 等服务端把某一章音频准备好；缓存命中时 /audio-progress 直接返回 done。 */
const waitAudioReady = async (
  itemId: string,
  tone: string,
  stopped: () => boolean,
  onPercent: (percent: number) => void,
): Promise<WaitResult> => {
  const deadline = Date.now() + 600_000;
  while (Date.now() < deadline) {
    if (stopped()) return 'stopped';
    try {
      const r = await fetch(
        `/audio-progress?item=${encodeURIComponent(itemId)}&tone=${encodeURIComponent(tone)}`,
      );
      if (r.ok) {
        const p = (await r.json()) as { stage?: string; percent?: number };
        if (typeof p.percent === 'number' && Number.isFinite(p.percent)) onPercent(p.percent);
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

export const useAudioDownloads = create<AudioDownloadsState>((set, get) => {
  const patch = (key: string, next: Partial<AudioDownloadJob>) => {
    const job = get().jobs[key];
    if (!job) return;
    const jobs = { ...get().jobs, [key]: { ...job, ...next } };
    set({ jobs });
    void patchAppState({ [STATE_KEY]: jobs });
  };

  const run = async (key: string) => {
    const flag = runs.get(key);
    const job = get().jobs[key];
    if (!flag || !job) return;
    let done = job.done;
    let failed = job.failed;
    let narrationPending = job.narrationPending || 0;
    let narrationFailed = job.narrationFailed || 0;
    let index = job.nextIndex;
    patch(key, { state: 'downloading', message: '', error: '' });
    // 主播分集缓存按「集」算，别把它写成章节
    const unit = job.scope === 'episodes' ? '集' : '章';

    for (; index < job.chapters.length; index += 1) {
      if (flag.aborted) break;
      const chapter = job.chapters[index];
      patch(key, { current: chapter.title, nextIndex: index, percent: 0 });
      try {
        let cacheItemId = chapter.id;
        let cacheTone = job.toneKey;
        if (job.scope === 'episodes') {
          cacheTone = '0';
          await primeAudio(chapter.id, 0, () => flag.aborted);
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
          for (const episodeId of episodeIds) {
            await primeAudio(episodeId, 0, () => flag.aborted);
            const state = await waitAudioReady(
              episodeId,
              cacheTone,
              () => flag.aborted,
              (percent) => {
                patch(key, {
                  percent: Math.max(1, Math.min(99, Math.round(percent))),
                  overall: overallOf(job.total, done, failed, percent),
                });
              },
            );
            if (state === 'stopped') break;
            if (state !== 'done') throw new Error('音频准备超时');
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
          if (flag.aborted) break;
          rememberAudioDownload({
            bookId: job.bookId,
            bookTitle: job.bookTitle,
            chapterId: chapter.id,
            chapterTitle: chapter.title,
            chapterIndex: chapter.index,
            chapters: job.chapterCount,
            scope: 'chapters',
            abookId: job.abookId,
            toneKey: job.toneKey,
            toneLabel: job.toneLabel,
          });
          done += 1;
          patch(key, {
            done,
            narrationPending,
            narrationFailed,
            nextIndex: index + 1,
            current: '',
            percent: 0,
            overall: overallOf(job.total, done, failed, 0),
          });
          continue;
        } else {
          const toneNumber = Number(job.toneKey);
          if (!Number.isFinite(toneNumber)) throw new Error('AI 音色 id 不合法');
          await primeAudio(chapter.id, toneNumber, () => flag.aborted);
        }
        const state = await waitAudioReady(
          cacheItemId,
          cacheTone,
          () => flag.aborted,
          (percent) => {
            patch(key, {
              percent: Math.max(1, Math.min(99, Math.round(percent))),
              overall: overallOf(job.total, done, failed, percent),
            });
          },
        );
        if (state === 'stopped') break;
        if (state !== 'done') throw new Error('音频准备超时');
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
      } catch {
        if (flag.aborted) break;
        failed += 1;
      }
      done += 1;
      patch(key, {
        done,
        failed,
        narrationPending,
        narrationFailed,
        nextIndex: index + 1,
        current: '',
        percent: 0,
        overall: overallOf(job.total, done, failed, 0),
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
          overall: overallOf(job.total, done, failed, 0),
          message: `已暂停，本次完成 ${done - failed} ${unit}`,
          endedAt: Date.now(),
        });
        return;
      }
      const message = `已停止：本次完成 ${done - failed} ${unit}${failed ? `，失败 ${failed} ${unit}` : ''}${textNote(narrationPending, narrationFailed)}`;
      patch(key, {
        state: 'canceled',
        current: '',
        percent: 0,
        overall: overallOf(job.total, done, failed, 0),
        message,
        endedAt: Date.now(),
      });
      toastOk(message);
      return;
    }

    if (failed > 0) {
      const message = `听书缓存结束：成功 ${done - failed} ${unit}，失败 ${failed} ${unit}${textNote(narrationPending, narrationFailed)}`;
      patch(key, {
        state: 'error',
        current: '',
        percent: 0,
        overall: overallOf(job.total, done, failed, 0),
        error: message,
        endedAt: Date.now(),
      });
      toastError(message);
    } else {
      const message = `已缓存 ${done} ${unit}听书音频${textNote(narrationPending, narrationFailed)}`;
      patch(key, {
        state: 'done',
        current: '',
        percent: 0,
        overall: 100,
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
      runs.get(key) && (runs.get(key)!.aborted = true);
      const flag: RunFlag = { aborted: false };
      runs.set(key, flag);
      pausedIntents.delete(key);
      set({
        attention: Date.now(),
        jobs: {
          ...get().jobs,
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
            narrationPending: 0,
            narrationFailed: 0,
            current: '',
            percent: 0,
            overall: 0,
            state: 'queued',
            message: '',
            error: '',
            startedAt: Date.now(),
            endedAt: 0,
          },
        },
      });
      void patchAppState({ [STATE_KEY]: get().jobs });
      void run(key);
    },

    pause: (key) => {
      const job = get().jobs[key];
      if (!job || !isAudioJobActive(job)) return;
      pausedIntents.add(key);
      patch(key, { state: 'paused', message: '已暂停，可随时继续', current: '', percent: 0 });
      const flag = runs.get(key);
      if (flag) flag.aborted = true;
    },

    resume: (key) => {
      const job = get().jobs[key];
      if (!job || job.state !== 'paused') return;
      pausedIntents.delete(key);
      const flag: RunFlag = { aborted: false };
      runs.set(key, flag);
      void run(key);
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
      const jobs = { ...get().jobs };
      delete jobs[key];
      set({ jobs });
      void patchAppState({ [STATE_KEY]: jobs });
    },
  };
});
