export interface DramaPrewarmEpisode {
  videoId: string;
  index: number;
  needUnlock?: boolean;
}

export interface DramaPrewarmData {
  seriesId?: string;
  videoId: string;
  index: number;
  episodes?: DramaPrewarmEpisode[];
}

export interface DramaPrewarmTarget {
  seriesId: string;
  videoId: string;
  quality: string;
}

export const DRAMA_PREWARM_DELAY_MS = 1200;
/** 前端预热失败后的有限退避重试间隔（共最多 3 次尝试：首次 + 2 次重试）。 */
export const DRAMA_PREWARM_RETRY_DELAYS_MS = [2000, 5000] as const;

/**
 * 计算下一集预热要请求的 dramaPlay 目标。
 *
 * 后端 DramaPlay(seriesId, videoId) 的 warmDrama 预热的是「该集之后」的后续集
 * （dramaNextVideoIDs 会跳过 index <= 当前集）：传当前集 N 才会预热 N+1..N+3，
 * 传下一集 N+1 只会预热 N+2..N+4，N+1 自己的 moov/CENC 计划/首块都没预热。
 * 所以普通分集应请求当前集，让服务端真正预热下一集。
 *
 * 本季最后一集没有后续集，改为请求下一季（videoId 为空，后端至少缓存分集并预热其后续集）。
 */
export function resolveDramaPrewarmTarget(
  data: DramaPrewarmData | null | undefined,
  seriesId: string,
  quality: string,
  nextSeasonId?: string,
): DramaPrewarmTarget | null {
  if (!data || !data.videoId) return null;
  const q = String(quality || '');
  const episodes = data.episodes || [];
  const hasFuture = episodes.some((episode) => (
    !!episode
    && !!episode.videoId
    && episode.index > data.index
    && !episode.needUnlock
  ));
  const currentSeries = String(data.seriesId || seriesId || '').trim();
  if (hasFuture && currentSeries) {
    return { seriesId: currentSeries, videoId: data.videoId, quality: q };
  }
  const next = String(nextSeasonId || '').trim();
  if (next && next !== currentSeries) {
    return { seriesId: next, videoId: '', quality: q };
  }
  return null;
}

/**
 * 当前分集在「本季」里紧邻的下一集（且未上锁）。
 *
 * 只认紧邻项，和页面「下一集 / 自动连播」的切集目标保持一致；下一集需要解锁或列表里
 * 没有下一集时返回 null，不凭空标「已预载」。
 */
export function resolveDramaNextPrewarmEpisode(
  data: DramaPrewarmData | null | undefined,
): DramaPrewarmEpisode | null {
  if (!data || !data.videoId) return null;
  const episodes = data.episodes || [];
  const currentPos = episodes.findIndex((episode) => !!episode && episode.videoId === data.videoId);
  if (currentPos < 0) return null;
  const next = episodes[currentPos + 1];
  if (!next || !next.videoId || next.needUnlock) return null;
  if (next.videoId === data.videoId) return null;
  return next;
}

/**
 * 选集面板「已预载」徽标的唯一判定：必须是当前季正在展示的紧邻下一集，
 * 且浏览器侧预热的 URL 与当前环境下该集应使用的 URL 完全一致、已确认首帧就绪。
 * 仅服务端预热过（没有浏览器首帧）不会返回 true，避免假标。
 */
export function shouldShowDramaPrewarmBadge(input: {
  episodeVideoId: string;
  nextEpisode: DramaPrewarmEpisode | null;
  nextSource: string;
  readySource: string;
  browsingSeasonId: string;
  currentSeriesId: string;
  isPlayingEpisode: boolean;
}): boolean {
  const nextVideoId = input.nextEpisode?.videoId || '';
  if (!nextVideoId || !input.nextSource || !input.readySource) return false;
  if (input.readySource !== input.nextSource) return false;
  if (input.episodeVideoId !== nextVideoId) return false;
  if (!input.currentSeriesId || input.browsingSeasonId !== input.currentSeriesId) return false;
  return !input.isPlayingEpisode;
}

/**
 * 去重 key 同时包含浏览器侧下一集源地址：同一当前集下清晰度/online/解锁状态或
 * 源 URL 变化时 key 会变化，调度器才会补跑浏览器预建，而不是被同集去重挡掉。
 */
export function dramaPrewarmKey(target: DramaPrewarmTarget, browserSource = ''): string {
  return `${target.seriesId}\u0001${target.videoId}\u0001${target.quality}\u0001${browserSource}`;
}

interface TimerApi {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

/**
 * 下一集预热调度器：同一集只排一次、切集/离开时取消旧定时器（含退避重试）、
 * 失败按 DRAMA_PREWARM_RETRY_DELAYS_MS 有限退避重试，重试耗尽后清掉去重 key 并回调 onError，
 * 旧 generation 回调即使晚到也不会串到新集。
 */
export class DramaPrewarmScheduler {
  private timer: unknown = undefined;
  private generation = 0;
  private key = '';
  private attempts = 0;
  private readonly timers: TimerApi;

  constructor(timers?: Partial<TimerApi>) {
    this.timers = {
      setTimeout: timers?.setTimeout ?? ((fn, ms) => setTimeout(fn, ms)),
      clearTimeout: timers?.clearTimeout ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>)),
    };
  }

  get pendingKey(): string {
    return this.key;
  }

  reset(): void {
    this.generation += 1;
    this.clearTimer();
    this.key = '';
    this.attempts = 0;
  }

  schedule(
    key: string,
    delayMs: number,
    run: () => Promise<unknown> | unknown,
    onError?: (err: unknown) => void,
  ): boolean {
    if (!key || this.key === key) return false;
    this.clearTimer();
    this.generation += 1;
    const generation = this.generation;
    this.key = key;
    this.attempts = 0;
    this.arm(generation, key, delayMs, run, onError);
    return true;
  }

  private arm(
    generation: number,
    key: string,
    delayMs: number,
    run: () => Promise<unknown> | unknown,
    onError?: (err: unknown) => void,
  ): void {
    this.timer = this.timers.setTimeout(() => {
      this.timer = undefined;
      if (generation !== this.generation || this.key !== key) return;
      this.attempts += 1;
      const attempt = this.attempts;
      const fail = (err: unknown) => {
        if (generation !== this.generation || this.key !== key) return;
        const retryDelay = DRAMA_PREWARM_RETRY_DELAYS_MS[attempt - 1];
        if (retryDelay != null) {
          this.arm(generation, key, retryDelay, run, onError);
          return;
        }
        this.key = '';
        this.attempts = 0;
        onError?.(err);
      };
      let result: Promise<unknown> | unknown;
      try {
        result = run();
      } catch (err) {
        fail(err);
        return;
      }
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        (result as Promise<unknown>).then(undefined, fail);
      }
    }, delayMs);
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      this.timers.clearTimeout(this.timer);
      this.timer = undefined;
    }
  }
}
