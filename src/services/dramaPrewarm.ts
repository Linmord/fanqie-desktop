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

export function dramaPrewarmKey(target: DramaPrewarmTarget): string {
  return `${target.seriesId}\u0001${target.videoId}\u0001${target.quality}`;
}

interface TimerApi {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

/**
 * 下一集预热调度器：同一集只排一次、切集/离开时取消旧定时器、
 * 失败后清掉去重 key 允许后续重试，避免旧 generation 回调串到新集。
 */
export class DramaPrewarmScheduler {
  private timer: unknown = undefined;
  private generation = 0;
  private key = '';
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
    this.timer = this.timers.setTimeout(() => {
      this.timer = undefined;
      if (generation !== this.generation) return;
      let result: Promise<unknown> | unknown;
      try {
        result = run();
      } catch (err) {
        if (generation === this.generation && this.key === key) this.key = '';
        onError?.(err);
        return;
      }
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        (result as Promise<unknown>).then(undefined, (err) => {
          if (generation === this.generation && this.key === key) this.key = '';
          onError?.(err);
        });
      }
    }, delayMs);
    return true;
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      this.timers.clearTimeout(this.timer);
      this.timer = undefined;
    }
  }
}
