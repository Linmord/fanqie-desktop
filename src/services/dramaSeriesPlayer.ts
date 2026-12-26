/**
 * 全剧无缝长片播放引擎（方案 A）。
 *
 * 一条全剧时间轴 = 各集时长累加；单个 <video> + 单个 MediaSource + 单个
 * SourceBuffer（mode='segments'）从第 1 集连续 append 到最后一集：
 * - 无损 remux 路径（H.264/浏览器原生支持编码）：后端 /drama-remux/<id>/segment
 *   请求带 `base=<该集全局起点秒数>`，后端把全局 base 写进 tfdt，前端
 *   timestampOffset 保持 0，segments 模式直接按 tfdt 放到全剧时间轴。
 * - WASM 流式转码路径（VVC / MSE 不支持 remux codec）：worker 输出的片段 tfdt
 *   是从 0 起的集内时间，append 前用 offsetFmp4Tfdt 按各轨 timescale 平移
 *   该集全局起点；转码供给器绝不自行 endOfStream，只有整部剧生产完毕才 EOS。
 *
 * 纯逻辑（时间轴映射、needUnlock 判定、背压状态机、跨集片段游标）均可直接在
 * node:test 中测试；MSE 相关部分在真实浏览器/无头 Edge 中验证。
 */

import {
  fmp4InitCompatible,
  isTimeBuffered,
  offsetFmp4Tfdt,
  parseFmp4InitInfo,
  parseFmp4TrackTimescalesDetailed,
  type Fmp4TrackTimescalesDetailed,
} from './dramaMseUtils.ts';
import { withDramaAuthToken } from './dramaQuality.ts';
import {
  resolveTranscodeJobPlan,
  type TranscodeJobPlan,
} from './transcodeCores.ts';

export interface SeriesEpisode {
  videoId: string;
  index: number;
  duration: number;
  needUnlock?: boolean;
  title?: string;
}

export interface SeriesTimelineEpisode extends SeriesEpisode {
  start: number;
  duration: number;
  needUnlock: boolean;
}

export interface SeriesTimeline {
  episodes: SeriesTimelineEpisode[];
  totalDuration: number;
}

export interface SeriesLocation {
  episodeIndex: number;
  localTime: number;
  globalTime: number;
  atEnd: boolean;
}

function finiteDuration(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * 选取全剧时间轴的单集时长：优先服务端返回的视频解码跨度
 * （X-Drama-Video-Duration），让下一集的视频 tfdt 正好接在上一集视频解码
 * 结束点上；缺失/非法时回退到容器总时长（X-Drama-Duration）。
 */
export function pickEpisodeTimelineDuration(videoHeader: unknown, fallbackHeader: unknown): number {
  const video = finiteDuration(videoHeader);
  return video > 0 ? video : finiteDuration(fallbackHeader);
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/**
 * 全剧模式外部 video 的倍速同步：按 HTMLMediaElement 规范，load()/换源会把
 * playbackRate 重置回 defaultPlaybackRate，所以两者必须一起设，并在每次重载后补一次。
 * preferred 缺省时沿用 video 当前的 defaultPlaybackRate（仍无效则回退 playbackRate/1）。
 */
export function syncSeriesPlaybackRate(
  video: Pick<HTMLVideoElement, 'playbackRate' | 'defaultPlaybackRate'>,
  preferred?: number,
): number {
  const candidates = [
    preferred,
    video.defaultPlaybackRate,
    video.playbackRate,
    1,
  ];
  let raw = 1;
  for (const value of candidates) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      raw = value;
      break;
    }
  }
  const rate = Math.min(3, Math.max(0.5, raw));
  try {
    video.defaultPlaybackRate = rate;
    video.playbackRate = rate;
  } catch {
    /* ignore */
  }
  return rate;
}

/**
 * 判断一次 seeking 事件是否由引擎内部设置 currentTime 触发。
 * 浏览器可能在极短时间内把目标值四舍五入到帧边界，因此允许小容差。
 */
export function isSeriesInternalSeek(
  videoTime: number,
  internalTarget: number | null | undefined,
  tolerance = 0.05,
): boolean {
  if (typeof internalTarget !== 'number' || !Number.isFinite(internalTarget)) return false;
  if (!Number.isFinite(videoTime)) return false;
  // 额外留 1e-6 吸收 12.05-12 这类二进制浮点误差。
  return Math.abs(videoTime - internalTarget) <= Math.max(0, tolerance) + 1e-6;
}

function rebuildTimeline(episodes: SeriesTimelineEpisode[]): SeriesTimeline {
  let acc = 0;
  const next = episodes.map((ep) => {
    const start = acc;
    acc += ep.duration;
    return { ...ep, start };
  });
  return { episodes: next, totalDuration: acc };
}

export function buildSeriesTimeline(episodes: SeriesEpisode[]): SeriesTimeline {
  const list: SeriesTimelineEpisode[] = (episodes || []).map((ep, i) => ({
    videoId: ep.videoId,
    index: Number.isFinite(Number(ep.index)) && Number(ep.index) > 0 ? Number(ep.index) : i + 1,
    duration: finiteDuration(ep.duration),
    needUnlock: !!ep.needUnlock,
    title: ep.title || '',
    start: 0,
  }));
  return rebuildTimeline(list);
}

/** 全剧时间 G -> (集下标, 集内时间)。边界归属下一集；负数/超界 clamp 到 [0, total]。 */
export function locateGlobalTime(timeline: SeriesTimeline, globalSec: number): SeriesLocation {
  const eps = timeline.episodes;
  const total = timeline.totalDuration;
  if (!eps.length) {
    return { episodeIndex: -1, localTime: 0, globalTime: 0, atEnd: true };
  }
  const g = clamp(Number.isFinite(globalSec) ? globalSec : 0, 0, total);
  let idx = 0;
  for (let i = 0; i < eps.length; i += 1) {
    if (g + 1e-9 >= eps[i].start) idx = i;
    else break;
  }
  const ep = eps[idx];
  const local = clamp(g - ep.start, 0, ep.duration);
  return {
    episodeIndex: idx,
    localTime: local,
    globalTime: Math.min(total, ep.start + local),
    atEnd: g >= total - 1e-9,
  };
}

export function findEpisodeIndex(timeline: SeriesTimeline, videoId: string): number {
  return timeline.episodes.findIndex((ep) => ep.videoId === videoId);
}

export function episodeStartOffset(timeline: SeriesTimeline, episodeIndex: number): number {
  return timeline.episodes[episodeIndex]?.start ?? 0;
}

/**
 * 用 init 头返回的真实时长修正某一集时长，重建后续集起点与总时长。
 * 已播放位置：在当前被修正的集内按比例保持；在后续集内保持同一集与集内偏移。
 */
export function updateTimelineForDuration(
  timeline: SeriesTimeline,
  episodeIndex: number,
  newDuration: number,
  currentGlobal: number,
): { timeline: SeriesTimeline; globalTime: number } {
  const ep = timeline.episodes[episodeIndex];
  const nextDuration = finiteDuration(newDuration);
  if (!ep || Math.abs(ep.duration - nextDuration) < 1e-6) {
    return { timeline, globalTime: clamp(currentGlobal, 0, timeline.totalDuration) };
  }
  const oldDuration = ep.duration;
  const oldLoc = locateGlobalTime(timeline, currentGlobal);
  const updatedEpisodes = timeline.episodes.map((item, i) => (
    i === episodeIndex ? { ...item, duration: nextDuration } : item
  ));
  const nextTimeline = rebuildTimeline(updatedEpisodes);
  const nextEp = nextTimeline.episodes[episodeIndex];
  let nextGlobal = clamp(currentGlobal, 0, timeline.totalDuration);
  if (oldLoc.episodeIndex === episodeIndex) {
    const fraction = oldDuration > 0 ? clamp(oldLoc.localTime / oldDuration, 0, 1) : 0;
    nextGlobal = nextEp.start + fraction * nextDuration;
  } else if (oldLoc.episodeIndex > episodeIndex) {
    nextGlobal = currentGlobal + (nextDuration - oldDuration);
  }
  return {
    timeline: nextTimeline,
    globalTime: clamp(nextGlobal, 0, nextTimeline.totalDuration),
  };
}

/** 若 globalSec 落在 needUnlock 集（含其起点边界）返回集下标，否则 null。 */
export function lockedEpisodeAt(timeline: SeriesTimeline, globalSec: number): number | null {
  const loc = locateGlobalTime(timeline, globalSec);
  if (loc.episodeIndex < 0) return null;
  return timeline.episodes[loc.episodeIndex]?.needUnlock ? loc.episodeIndex : null;
}

/** 从 fromIndex（含）开始找下一集未解锁集，找不到返回 -1。 */
export function findUnlockedEpisodeIndex(
  episodes: Pick<SeriesEpisode, 'needUnlock'>[],
  fromIndex: number,
): number {
  const start = Math.max(0, fromIndex);
  for (let i = start; i < episodes.length; i += 1) {
    if (!episodes[i].needUnlock) return i;
  }
  return -1;
}

export const SERIES_HIGH_WATER_SEC = 45;
export const SERIES_LOW_WATER_SEC = 15;

/** 全剧拉流背压滞回：领先缓冲 >45s 暂停生产，<15s 恢复。 */
export function nextSeriesBackpressureState(
  paused: boolean,
  bufferedAheadSec: number,
): 'pause' | 'resume' | null {
  if (!Number.isFinite(bufferedAheadSec)) return null;
  if (!paused && bufferedAheadSec > SERIES_HIGH_WATER_SEC) return 'pause';
  if (paused && bufferedAheadSec < SERIES_LOW_WATER_SEC) return 'resume';
  return null;
}

export const SERIES_SEGMENT_WINDOW_SEC = 4;

/** 单窗口可重试错误最多重试次数与指数退避基数（800 / 1600 / 3200ms）。 */
export const SERIES_MAX_WINDOW_RETRIES = 3;
export const SERIES_RETRY_BASE_DELAY_MS = 800;
/** 裸 204 持续重试失败后，仅当距离已知集时长不足该值才兜底进下一集，避免死循环。 */
export const SERIES_EMPTY_204_FALLBACK_REMAINING_SEC = 0.5;

export function seriesRetryDelayMs(attempt: number): number {
  const index = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
  return SERIES_RETRY_BASE_DELAY_MS * Math.pow(2, index);
}

export class DramaSeriesTimeoutError extends Error {
  constructor(message = '全剧片段请求超时') {
    super(message);
    this.name = 'DramaSeriesTimeoutError';
  }
}

export class DramaSeriesRetryableError extends Error {
  readonly code: string;
  constructor(message: string, code = 'retryable') {
    super(message);
    this.name = 'DramaSeriesRetryableError';
    this.code = code;
  }
}

export function dramaSeriesErrorCode(error: unknown): string {
  if (error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string') {
    return (error as { code: string }).code;
  }
  if (error instanceof DramaSeriesTimeoutError) return 'timeout';
  return '';
}

export function isRetryableDramaHttpStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

/** 502/503/429、网络错误与超时归类为可退避重试；编码/解析类错误不重试。 */
export function isRetryableSeriesError(error: unknown): boolean {
  if (!error) return false;
  if (error instanceof DramaSeriesTimeoutError || error instanceof DramaSeriesRetryableError) return true;
  if (error instanceof TypeError) return true;
  const name = typeof error === 'object' ? (error as { name?: string }).name : '';
  if (name === 'TimeoutError' || name === 'NetworkError') return true;
  const message = error instanceof Error ? error.message : String(error);
  return /timeout|timed out|failed to fetch|fetch failed|network\s*error|load failed|network request failed/i.test(message);
}

export interface DramaSegmentHeaderInfo {
  episodeEnd: boolean;
  segmentStart: number | null;
  segmentEnd: number | null;
}

type HeaderLike = { get?: (name: string) => string | null } | Record<string, unknown> | null | undefined;

function readHeaderCaseInsensitive(headers: HeaderLike, name: string): string | null {
  if (!headers) return null;
  const getter = (headers as { get?: unknown }).get;
  if (typeof getter === 'function') {
    try {
      const value = (getter as (key: string) => unknown).call(headers, name);
      return value == null ? null : String(value);
    } catch {
      return null;
    }
  }
  if (typeof headers === 'object') {
    const target = name.toLowerCase();
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() !== target) continue;
      const value = (headers as Record<string, unknown>)[key];
      return value == null ? null : String(value);
    }
  }
  return null;
}

function parseHeaderSeconds(value: string | null): number | null {
  if (value == null) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

export function parseDramaSegmentHeaders(headers: HeaderLike): DramaSegmentHeaderInfo {
  const episodeRaw = (readHeaderCaseInsensitive(headers, 'X-Drama-Episode-End') || '').trim();
  return {
    episodeEnd: episodeRaw === '1',
    segmentStart: parseHeaderSeconds(readHeaderCaseInsensitive(headers, 'X-Drama-Segment-Start')),
    segmentEnd: parseHeaderSeconds(readHeaderCaseInsensitive(headers, 'X-Drama-Segment-End')),
  };
}

export type DramaSegmentDecision =
  | { action: 'segment'; episodeEnd: boolean; segmentStart: number | null; segmentEnd: number | null }
  | { action: 'episode-end' }
  | { action: 'retry-empty'; reason: string }
  | { action: 'error'; retryable: boolean; status: number };

/** 按新后端契约判定 /segment 响应：204 只有带 X-Drama-Episode-End: 1 才表示本集结束。 */
export function decideDramaSegmentResponse(status: number, headers: HeaderLike): DramaSegmentDecision {
  const info = parseDramaSegmentHeaders(headers);
  if (status === 204) {
    if (info.episodeEnd) return { action: 'episode-end' };
    return { action: 'retry-empty', reason: '全剧片段暂无可播数据（204 未标记集尾）' };
  }
  if (status === 200) {
    return {
      action: 'segment',
      episodeEnd: info.episodeEnd,
      segmentStart: info.segmentStart,
      segmentEnd: info.segmentEnd,
    };
  }
  return {
    action: 'error',
    retryable: isRetryableDramaHttpStatus(status),
    status,
  };
}

/** 裸 204 重试耗尽后，仅当该集已知时长剩余不足 0.5s 才允许兜底进入下一集。 */
export function canFallbackEmpty204ToNextEpisode(episodeDuration: number, localStart: number): boolean {
  const duration = finiteDuration(episodeDuration);
  if (!(duration > 0)) return false;
  const start = Number.isFinite(localStart) ? Math.max(0, localStart) : 0;
  return duration - start < SERIES_EMPTY_204_FALLBACK_REMAINING_SEC;
}

export interface SeriesProducerRecoveryInput {
  disposed: boolean;
  failed: boolean;
  producerRunning: boolean;
  hardSeeking: boolean;
  bufferedAheadSec: number;
  fetchDone: boolean;
  unlockIndex: number | null;
}

/** play()/重试按钮是否应重新拉起生产循环：失败后手动恢复，或生产已停但缓冲不足且未到剧尾。 */
export function shouldRecoverSeriesProducer(input: SeriesProducerRecoveryInput): boolean {
  if (input.disposed || input.unlockIndex != null) return false;
  if (input.failed) return true;
  if (input.producerRunning || input.hardSeeking || input.fetchDone) return false;
  return input.bufferedAheadSec < SERIES_HIGH_WATER_SEC;
}

export interface BufferedRangeListLike {
  length: number;
  start(index: number): number;
  end(index: number): number;
}

export interface BufferedRemovalRange {
  start: number;
  end: number;
}

/**
 * QuotaExceededError 时找下一段可回收的已播缓冲：只清理到 current - keepAheadSec 之前，
 * 优先整段/整段前部删除，循环调用直到 append 成功或没有可清理区间。
 */
export function nextQuotaRemovalRange(
  buffered: BufferedRangeListLike | null | undefined,
  currentTime: number,
  keepAheadSec = 2,
): BufferedRemovalRange | null {
  if (!buffered || buffered.length <= 0) return null;
  const current = Number.isFinite(currentTime) ? Math.max(0, currentTime) : 0;
  const cutoff = current - (Number.isFinite(keepAheadSec) ? Math.max(0, keepAheadSec) : 2);
  if (!(cutoff > 1e-6)) return null;
  for (let i = 0; i < buffered.length; i += 1) {
    let s = Number.NaN;
    let e = Number.NaN;
    try {
      s = buffered.start(i);
      e = buffered.end(i);
    } catch {
      continue;
    }
    if (!Number.isFinite(s) || !Number.isFinite(e)) continue;
    if (s >= cutoff - 1e-6) continue;
    const removeEnd = Math.min(e, cutoff);
    if (removeEnd > s + 1e-6) return { start: s, end: removeEnd };
  }
  return null;
}

export const TRANSCODE_FEEDER_HIGH_WATER_BYTES = 24 * 1024 * 1024;
export const TRANSCODE_FEEDER_LOW_WATER_BYTES = 6 * 1024 * 1024;

export function nextTranscodeFeederBackpressure(
  paused: boolean,
  bytesQueued: number,
): 'pause' | 'resume' | null {
  if (!Number.isFinite(bytesQueued)) return null;
  if (!paused && bytesQueued > TRANSCODE_FEEDER_HIGH_WATER_BYTES) return 'pause';
  if (paused && bytesQueued < TRANSCODE_FEEDER_LOW_WATER_BYTES) return 'resume';
  return null;
}

export interface SeriesFetchCursor {
  episodeIndex: number;
  localStart: number;
}

export interface SeriesSegmentRequest {
  episodeIndex: number;
  videoId: string;
  localStart: number;
  base: number;
  windowSec: number;
}

export interface SeriesFetchPlan {
  cursor: SeriesFetchCursor;
  request: SeriesSegmentRequest | null;
  blockedUnlockIndex: number | null;
  done: boolean;
}

/**
 * 纯函数：根据当前拉流游标给出下一段请求（跨集自动前进，遇 needUnlock 集停下）。
 * 已超过本集时长时自动切到下一集 localStart=0。
 */
export function planSeriesSegmentRequest(
  timeline: SeriesTimeline,
  cursor: SeriesFetchCursor,
  windowSec = SERIES_SEGMENT_WINDOW_SEC,
): SeriesFetchPlan {
  let idx = Math.max(0, Math.floor(cursor.episodeIndex));
  let localStart = Math.max(0, cursor.localStart);
  const win = windowSec > 0 ? windowSec : SERIES_SEGMENT_WINDOW_SEC;
  while (idx < timeline.episodes.length) {
    const ep = timeline.episodes[idx];
    if (ep.needUnlock) {
      return {
        cursor: { episodeIndex: idx, localStart },
        request: null,
        blockedUnlockIndex: idx,
        done: false,
      };
    }
    if (ep.duration <= 0) {
      idx += 1;
      localStart = 0;
      continue;
    }
    if (localStart >= ep.duration - 1e-6) {
      idx += 1;
      localStart = 0;
      continue;
    }
    return {
      cursor: { episodeIndex: idx, localStart },
      request: {
        episodeIndex: idx,
        videoId: ep.videoId,
        localStart,
        base: ep.start,
        windowSec: win,
      },
      blockedUnlockIndex: null,
      done: false,
    };
  }
  return {
    cursor: { episodeIndex: timeline.episodes.length, localStart: 0 },
    request: null,
    blockedUnlockIndex: null,
    done: true,
  };
}

/** 一个窗口成功拉取后推进游标（后端窗口不重不漏，按 dur 步进即可）。 */
export function advanceSeriesFetchCursor(
  cursor: SeriesFetchCursor,
  windowSec = SERIES_SEGMENT_WINDOW_SEC,
): SeriesFetchCursor {
  const next = cursor.localStart + (windowSec > 0 ? windowSec : SERIES_SEGMENT_WINDOW_SEC);
  return { episodeIndex: cursor.episodeIndex, localStart: Math.round(next * 1000) / 1000 };
}

/**
 * 后端 remux 窗口按关键帧对齐后可能比请求的 windowSec 长（关键帧稀疏时甚至跨多个窗口）。
 * 优先按响应头 X-Drama-Segment-End（本集实际窗口尾）推进，缺失或异常时退回固定窗口步进。
 */
export function advanceSeriesFetchCursorTo(
  cursor: SeriesFetchCursor,
  endSec: number | null,
  windowSec = SERIES_SEGMENT_WINDOW_SEC,
  _startSec: number | null = null,
): SeriesFetchCursor {
  // 后端返回段可能从早于请求 start 的 prevKeyframe 开始（startSec < cursor.localStart），
  // 推进只看真实窗口尾且只前进不回退：窗口尾覆盖了未播区间就推进到窗口尾。
  if (endSec != null && Number.isFinite(endSec) && endSec > cursor.localStart + 1e-6) {
    return {
      episodeIndex: cursor.episodeIndex,
      localStart: Math.max(cursor.localStart, Math.round(endSec * 1000) / 1000),
    };
  }
  return advanceSeriesFetchCursor(cursor, windowSec);
}

export function isSeriesFetchDone(timeline: SeriesTimeline, cursor: SeriesFetchCursor): boolean {
  return planSeriesSegmentRequest(timeline, cursor).done;
}

export interface SeriesEngineState {
  globalTime: number;
  duration: number;
  episodeIndex: number;
  episodeNumber: number;
  episodeVideoId: string;
  episodeTitle: string;
  episodeStart: number;
  episodeDuration: number;
  localTime: number;
  playing: boolean;
  bufferedEnd: number;
  buffering: boolean;
  unlockIndex: number | null;
  ended: boolean;
}

export interface DramaSeriesEngineOptions {
  video: HTMLVideoElement;
  episodes: SeriesEpisode[];
  seriesId?: string;
  quality?: string;
  hevc?: boolean;
  /** 起始全剧全局秒数；默认 0 */
  startTime?: number;
  autoPlay?: boolean;
  /** 全剧模式期望倍速（0.5~3）；可传 getter 读取用户中途改过的实时倍速，换源/load 后由引擎重新应用 */
  playbackRate?: number | (() => number);
  baseUrl?: string;
  /** 流式转码 worker 的输入源地址（默认 /drama-source/<id>?q=） */
  sourceUrlForEpisode?: (episode: SeriesTimelineEpisode, quality: string) => string;
  fetchImpl?: typeof fetch;
  createWorker?: () => Worker;
  /** 当前 VVC 转码核心数计划；页面传入读取账号设置的实现，缺省按自动档。 */
  getTranscodePlan?: () => TranscodeJobPlan;
  createMediaSource?: () => MediaSource;
  onState?: (state: SeriesEngineState) => void;
  onEpisodeChange?: (episodeIndex: number, episode: SeriesTimelineEpisode, localTime: number) => void;
  onNeedUnlock?: (episodeIndex: number, episode: SeriesTimelineEpisode) => void;
  onEnded?: () => void;
  onError?: (error: Error) => void;
  /** 失败态被手动重试/播放恢复后通知 UI 清掉错误提示 */
  onRecovered?: () => void;
}

function abortError(): Error {
  try {
    return new DOMException('Aborted', 'AbortError');
  } catch {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    return err;
  }
}

function isAbort(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError';
}

function formatSeconds(value: number): string {
  const rounded = Math.round(value * 1000) / 1000;
  return String(rounded);
}

/* -------------------------------------------------------------------------- */
/* WASM 流式转码单集供给器：复用 public/workers/bvc2-worker.js 的 stream-* 协议   */
/* -------------------------------------------------------------------------- */

type TranscodeEvent =
  | { kind: 'init'; bytes: Uint8Array; mime: string; duration: number; timescales: Fmp4TrackTimescalesDetailed }
  | { kind: 'segment'; bytes: Uint8Array }
  | { kind: 'done' }
  | { kind: 'error'; error: Error };

let transcodeJobSeq = 0;

class TranscodeFeeder {
  private readonly source: string;
  private worker: Worker | null;
  private events: TranscodeEvent[] = [];
  private waiters: Array<() => void> = [];
  private done = false;
  private disposed = false;
  private jobId = ++transcodeJobSeq;
  private pausedForBackpressure = false;
  private bytesQueued = 0;

  constructor(
    source: string,
    createWorker: () => Worker,
    plan?: TranscodeJobPlan,
  ) {
    this.source = source;
    this.worker = null;
    try {
      const worker = createWorker();
      this.worker = worker;
      worker.onmessage = (event: MessageEvent) => this.handleMessage(event.data);
      worker.onerror = (event: ErrorEvent) => {
        this.pushEvent({ kind: 'error', error: new Error(event.message || 'bvc2 stream worker failed') });
      };
      worker.onmessageerror = () => {
        this.pushEvent({ kind: 'error', error: new Error('bvc2 stream worker message error') });
      };
      worker.postMessage({
        type: 'stream-transcode',
        id: this.jobId,
        source: this.source,
        crf: 27,
        preset: 0,
        startTime: 0,
        cores: plan?.effectiveCores,
        decodeThreads: plan?.decode,
        encodeThreads: plan?.encode,
        // 全剧流式转码边转边 append，不需要 worker 在内存里拼整集缓存。
        accumulate: false,
      });
    } catch (error) {
      this.pushEvent({ kind: 'error', error: error instanceof Error ? error : new Error(String(error)) });
    }
  }

  private postControl(action: 'pause' | 'resume' | 'cancel'): void {
    try {
      this.worker?.postMessage({ type: 'stream-control', id: this.jobId, action });
    } catch {
      /* ignore */
    }
  }

  private maybeBackpressure(): void {
    if (this.disposed || this.done) return;
    const action = nextTranscodeFeederBackpressure(this.pausedForBackpressure, this.bytesQueued);
    if (action === 'pause') {
      this.pausedForBackpressure = true;
      this.postControl('pause');
    } else if (action === 'resume') {
      this.pausedForBackpressure = false;
      this.postControl('resume');
    }
  }

  private pushEvent(event: TranscodeEvent): void {
    if (this.disposed) return;
    this.events.push(event);
    if (event.kind === 'segment') this.bytesQueued += event.bytes.length;
    this.maybeBackpressure();
    const waiter = this.waiters.shift();
    if (waiter) waiter();
  }

  private handleMessage(data: any): void {
    if (this.disposed || !data || data.id !== this.jobId) return;
    if (data.type === 'stream-init') {
      const bytes = new Uint8Array(data.data);
      let mime = '';
      let timescales: Fmp4TrackTimescalesDetailed = { video: 0, audio: 0, tracks: [] };
      try {
        mime = parseFmp4InitInfo(bytes).mimeCodec;
        timescales = parseFmp4TrackTimescalesDetailed(bytes);
      } catch {
        mime = '';
      }
      if (!mime && typeof data.codec === 'string') mime = data.codec;
      if (!mime) {
        this.pushEvent({ kind: 'error', error: new Error('无法解析转码 init 的编码信息') });
        return;
      }
      this.pushEvent({
        kind: 'init',
        bytes,
        mime,
        duration: finiteDuration(data.duration),
        timescales,
      });
      return;
    }
    if (data.type === 'stream-segment') {
      this.pushEvent({ kind: 'segment', bytes: new Uint8Array(data.data) });
      return;
    }
    if (data.type === 'stream-done') {
      this.done = true;
      this.pushEvent({ kind: 'done' });
      return;
    }
    if (data.type === 'stream-error') {
      this.pushEvent({ kind: 'error', error: new Error(data.message || 'stream transcode failed') });
    }
  }

  private async takeEvent(): Promise<TranscodeEvent> {
    for (;;) {
      if (this.events.length > 0) {
        const event = this.events.shift()!;
        if (event.kind === 'segment') {
          this.bytesQueued = Math.max(0, this.bytesQueued - event.bytes.length);
          this.maybeBackpressure();
        }
        return event;
      }
      if (this.disposed) throw abortError();
      await new Promise<void>((resolve) => this.waiters.push(resolve));
      if (this.disposed) throw abortError();
    }
  }

  async start(): Promise<Extract<TranscodeEvent, { kind: 'init' }>> {
    for (;;) {
      const event = await this.takeEvent();
      if (event.kind === 'init') return event;
      if (event.kind === 'error') throw event.error;
      if (event.kind === 'done') throw new Error('流式转码未产出 init 分段');
    }
  }

  async next(): Promise<{ kind: 'segment'; bytes: Uint8Array } | { kind: 'done' }> {
    for (;;) {
      const event = await this.takeEvent();
      if (event.kind === 'segment') return { kind: 'segment', bytes: event.bytes };
      if (event.kind === 'done') return { kind: 'done' };
      if (event.kind === 'error') throw event.error;
      // 重复 init 忽略
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.postControl('cancel');
    const worker = this.worker;
    this.worker = null;
    if (worker) {
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      try {
        worker.terminate();
      } catch {
        /* ignore */
      }
    }
    this.events = [];
    const waiters = this.waiters.splice(0);
    for (const waiter of waiters) {
      try {
        waiter();
      } catch {
        /* ignore */
      }
    }
  }
}

/* -------------------------------------------------------------------------- */
/* 全剧 MSE 引擎                                                               */
/* -------------------------------------------------------------------------- */

interface PreparedEpisode {
  index: number;
  mode: 'remux' | 'transcode';
  mime: string;
  feeder?: TranscodeFeeder;
  timescales?: Fmp4TrackTimescalesDetailed;
}

export class DramaSeriesEngine {
  readonly video: HTMLVideoElement;
  private readonly options: DramaSeriesEngineOptions;
  private readonly fetchImpl: typeof fetch;
  private readonly createWorker: () => Worker;
  private readonly getTranscodePlan: () => TranscodeJobPlan;
  private readonly createMediaSource: () => MediaSource;
  private timeline: SeriesTimeline;
  private mediaSource: MediaSource | null = null;
  private objectUrl = '';
  private sourceBuffer: SourceBuffer | null = null;
  private sourceBufferMime = '';
  /** 当前 SourceBuffer 已追加的 init 段，用于跨集复用兼容解码配置，避免重建解码器。 */
  private appendedInit: Uint8Array | null = null;
  private gen = 0;
  private disposed = false;
  private cursor: SeriesFetchCursor = { episodeIndex: 0, localStart: 0 };
  private prepared: PreparedEpisode | null = null;
  private producerRunning = false;
  private kickRequested = false;
  /** hardSeek 清缓冲/重置游标期间禁止启动新生产循环，避免旧游标抢先 append 到旧时间线。 */
  private hardSeeking = false;
  private bpPaused = false;
  private unlockIndex: number | null = null;
  private tickTimer: number | undefined;
  private videoListeners: Array<[string, EventListener]> = [];
  private fetchAbort: AbortController | null = null;
  private firstReadySettled = false;
  private firstReadyResolve: (() => void) | null = null;
  private firstReadyReject: ((error: Error) => void) | null = null;
  private pendingSeekTarget: number | null = null;
  /** 引擎内部最后一次 currentTime 赋值，用于区分外部（原生控件/脚本）seek 并重定向到 seekGlobal。 */
  private internalSeekTarget: number | null = null;
  private externalSeekRedirect: number | null = null;
  private seekWaiters: Array<{ gen: number; resolve: () => void; reject: (error: Error) => void; timer: number }> = [];
  private eosSent = false;
  private lastEmittedEpisode = -2;
  private lastState: SeriesEngineState | null = null;
  private failedError: Error | null = null;
  private familyAbort = new AbortController();

  constructor(options: DramaSeriesEngineOptions) {
    this.options = options;
    this.video = options.video;
    this.timeline = buildSeriesTimeline(options.episodes);
    this.fetchImpl = options.fetchImpl || ((input, init) => fetch(input, init));
    this.createWorker = options.createWorker || (() => new Worker('/workers/bvc2-worker.js', { type: 'module' }));
    this.getTranscodePlan = options.getTranscodePlan || (() => {
      const nav = typeof navigator !== 'undefined'
        ? navigator as Navigator & { deviceMemory?: number }
        : null;
      return resolveTranscodeJobPlan('auto', nav?.hardwareConcurrency, nav?.deviceMemory);
    });
    this.createMediaSource = options.createMediaSource || (() => new MediaSource());
  }

  get episodes(): SeriesTimelineEpisode[] {
    return this.timeline.episodes;
  }

  get totalDuration(): number {
    return this.timeline.totalDuration;
  }

  get currentTime(): number {
    return this.video.currentTime || 0;
  }

  get duration(): number {
    return this.timeline.totalDuration;
  }

  get currentState(): SeriesEngineState | null {
    return this.lastState;
  }

  get unlockEpisodeIndex(): number | null {
    return this.unlockIndex;
  }

  private baseUrl(): string {
    return this.options.baseUrl || '';
  }

  private quality(): string {
    return this.options.quality || '';
  }

  private preferredPlaybackRate(): number | undefined {
    const pref = this.options.playbackRate;
    return typeof pref === 'function' ? pref() : pref;
  }

  private hevcFlag(): string {
    return this.options.hevc ? '1' : '0';
  }

  private remuxInitUrl(videoId: string): string {
    return `${this.baseUrl()}/drama-remux/${encodeURIComponent(videoId)}/init?q=${encodeURIComponent(this.quality())}&hevc=${this.hevcFlag()}`;
  }

  private remuxSegmentUrl(videoId: string, localStart: number, base: number, windowSec: number): string {
    return `${this.baseUrl()}/drama-remux/${encodeURIComponent(videoId)}/segment`
      + `?q=${encodeURIComponent(this.quality())}&hevc=${this.hevcFlag()}`
      + `&start=${formatSeconds(localStart)}&dur=${formatSeconds(windowSec)}&base=${formatSeconds(base)}`;
  }

  private transcodeSourceUrl(episode: SeriesTimelineEpisode): string {
    if (this.options.sourceUrlForEpisode) return this.options.sourceUrlForEpisode(episode, this.quality());
    let path = `${this.baseUrl()}/drama-source/${encodeURIComponent(episode.videoId)}?q=${encodeURIComponent(this.quality())}`;
    if (typeof window !== 'undefined' && window.location) {
      try {
        path = new URL(path, window.location.href).href;
      } catch {
        /* keep path */
      }
    }
    return path;
  }

  private clearFailedError(): boolean {
    const had = this.failedError != null;
    if (had) {
      this.failedError = null;
      if (this.prepared?.mode === 'transcode') {
        try {
          this.prepared.feeder?.dispose();
        } catch {
          /* ignore */
        }
        this.prepared = null;
      }
      if (!this.disposed) this.options.onRecovered?.();
    }
    return had;
  }

  async start(): Promise<void> {
    if (this.disposed) return;
    if (typeof MediaSource === 'undefined') {
      throw new Error('当前环境不支持 MediaSource');
    }
    this.bindVideoEvents();
    const ms = this.createMediaSource();
    this.mediaSource = ms;
    this.objectUrl = URL.createObjectURL(ms);
    const opened = new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('MediaSource 打开超时')), 12000);
      ms.addEventListener('sourceopen', () => {
        window.clearTimeout(timer);
        resolve();
      }, { once: true });
      ms.addEventListener('sourceclose', () => {
        if (!this.disposed) reject(new Error('MediaSource closed'));
      }, { once: true });
    });
    this.video.src = this.objectUrl;
    try {
      this.video.load();
    } catch {
      /* ignore */
    }
    syncSeriesPlaybackRate(this.video, this.preferredPlaybackRate());
    await opened;
    if (this.disposed) return;
    this.setMediaDuration(this.timeline.totalDuration);

    const startGlobal = clamp(Number(this.options.startTime) || 0, 0, this.timeline.totalDuration);
    const loc = locateGlobalTime(this.timeline, startGlobal);
    if (loc.episodeIndex < 0) return;
    this.tickTimer = window.setInterval(() => this.tick(), 200);
    if (this.timeline.episodes[loc.episodeIndex]?.needUnlock) {
      this.unlockIndex = loc.episodeIndex;
      this.options.onNeedUnlock?.(loc.episodeIndex, this.timeline.episodes[loc.episodeIndex]);
      this.resolveFirstReady();
      this.emitState();
      return;
    }
    this.cursor = { episodeIndex: loc.episodeIndex, localStart: loc.localTime };
    if (startGlobal > 0.01) this.pendingSeekTarget = startGlobal;
    const readyPromise = this.waitForFirstReady(20000);
    const seekPromise = this.pendingSeekTarget != null ? this.waitForPendingSeek(this.gen, 20000) : Promise.resolve();
    this.kickProducer();
    await Promise.all([readyPromise, seekPromise]);
    if (this.disposed || this.unlockIndex != null) return;
    if (this.options.autoPlay !== false) {
      try {
        await this.video.play();
      } catch {
        /* autoplay may be blocked; user can press play */
      }
    }
    this.emitState();
  }

  private waitForFirstReady(timeoutMs: number): Promise<void> {
    if (this.firstReadySettled) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        reject(new Error('全剧起播超时'));
      }, timeoutMs);
      this.firstReadyResolve = () => {
        window.clearTimeout(timer);
        resolve();
      };
      this.firstReadyReject = (error) => {
        window.clearTimeout(timer);
        reject(error);
      };
    });
  }

  private resolveFirstReady(): void {
    if (this.firstReadySettled) return;
    this.firstReadySettled = true;
    const resolve = this.firstReadyResolve;
    this.firstReadyResolve = null;
    this.firstReadyReject = null;
    resolve?.();
  }

  private rejectReady(error: Error): void {
    if (this.firstReadySettled) return;
    this.firstReadySettled = true;
    const reject = this.firstReadyReject;
    this.firstReadyResolve = null;
    this.firstReadyReject = null;
    reject?.(error);
  }

  private waitForPendingSeek(gen: number, timeoutMs: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.seekWaiters = this.seekWaiters.filter((w) => w.timer !== timer);
        reject(new Error('全剧跳转超时'));
      }, timeoutMs);
      this.seekWaiters.push({ gen, resolve, reject, timer });
    });
  }

  private resolveSeekWaiters(): void {
    const waiters = this.seekWaiters.splice(0);
    for (const waiter of waiters) {
      window.clearTimeout(waiter.timer);
      if (waiter.gen === this.gen) waiter.resolve();
      else waiter.reject(abortError());
    }
  }

  private rejectSeekWaiters(error: Error): void {
    const waiters = this.seekWaiters.splice(0);
    for (const waiter of waiters) {
      window.clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  private bindVideoEvents(): void {
    const add = (type: string, listener: EventListener) => {
      this.video.addEventListener(type, listener);
      this.videoListeners.push([type, listener]);
    };
    add('timeupdate', () => this.handleTime());
    add('progress', () => this.handleTime());
    add('play', () => {
      if (this.failedError) {
        // 用户直接触发播放等价于手动重试：清失败态并重新拉起生产循环。
        this.clearFailedError();
        this.bpPaused = false;
      }
      this.checkBoundary();
      if (this.unlockIndex != null) {
        try {
          this.video.pause();
        } catch {
          /* ignore */
        }
      }
      this.kickProducer();
      this.emitState();
    });
    add('pause', () => this.emitState());
    add('playing', () => this.emitState());
    add('waiting', () => this.emitState());
    add('canplay', () => this.emitState());
    add('durationchange', () => this.emitState());
    add('seeking', () => this.handleVideoSeeking());
    add('seeked', () => {
      this.internalSeekTarget = null;
      this.externalSeekRedirect = null;
      this.checkBoundary();
      this.emitState();
    });
    add('ended', () => this.handleEnded());
    add('error', () => {
      const code = this.video.error?.code || 0;
      this.fail(new Error(`全剧视频播放错误 video error ${code}`));
    });
  }

  private unbindVideoEvents(): void {
    for (const [type, listener] of this.videoListeners) {
      try {
        this.video.removeEventListener(type, listener);
      } catch {
        /* ignore */
      }
    }
    this.videoListeners = [];
  }

  private setInternalCurrentTime(next: number): void {
    if (!Number.isFinite(next)) return;
    this.internalSeekTarget = next;
    try {
      this.video.currentTime = next;
    } catch {
      this.internalSeekTarget = null;
    }
  }

  /**
   * 全剧画中画/原生控件直接改 video.currentTime 时浏览器只播放已缓冲片段，不会更新引擎游标；
   * 这里把非引擎发起的 seek 统一转成 seekGlobal，保证重定位游标、重新拉流并避免永久转圈。
   */
  private handleVideoSeeking(): void {
    if (this.disposed) return;
    const target = Number.isFinite(this.video.currentTime) ? this.video.currentTime : 0;
    if (isSeriesInternalSeek(target, this.internalSeekTarget)) {
      this.emitState();
      return;
    }
    // hardSeek 清缓冲/重建期间视频元素自身也会进入 seeking，此时不能再次触发 seekGlobal。
    if (this.hardSeeking || this.pendingSeekTarget != null) {
      this.emitState();
      return;
    }
    if (this.externalSeekRedirect != null && Math.abs(target - this.externalSeekRedirect) <= 0.05) {
      this.emitState();
      return;
    }
    this.internalSeekTarget = null;
    this.externalSeekRedirect = target;
    void this.seekGlobal(target)
      .catch((error) => this.fail(error))
      .finally(() => {
        if (this.externalSeekRedirect === target) this.externalSeekRedirect = null;
      });
    this.emitState();
  }

  private handleTime(): void {
    if (this.disposed) return;
    this.checkBoundary();
    this.emitState();
    if (!this.bpPaused && this.bufferedAhead() < SERIES_LOW_WATER_SEC + 5) this.kickProducer();
  }

  private handleEnded(): void {
    if (this.disposed) return;
    this.emitState();
    this.options.onEnded?.();
  }

  private tick(): void {
    if (this.disposed) return;
    this.checkBoundary();
    this.emitState();
    if (this.unlockIndex == null) {
      const ahead = this.bufferedAhead();
      const action = nextSeriesBackpressureState(this.bpPaused, ahead);
      if (action === 'pause') {
        this.bpPaused = true;
      } else if (action === 'resume') {
        this.bpPaused = false;
        this.kickProducer();
      } else if (!this.bpPaused && ahead < SERIES_HIGH_WATER_SEC) {
        this.kickProducer();
      }
    }
  }

  /**
   * 失败后的手动恢复通道：保留 cursor/prepared，清失败态与背压暂停并重新拉起生产循环。
   * 不发 abort / 不递增 gen，因此断点续拉从失败窗口继续。
   */
  retryProducer(): void {
    if (this.disposed) return;
    this.clearFailedError();
    if (this.unlockIndex != null) return;
    this.bpPaused = false;
    this.kickProducer();
  }

  play(): void {
    if (this.disposed) return;
    this.checkBoundary();
    if (this.unlockIndex != null) {
      try {
        this.video.pause();
      } catch {
        /* ignore */
      }
      const ep = this.timeline.episodes[this.unlockIndex];
      if (ep) this.options.onNeedUnlock?.(this.unlockIndex, ep);
      this.emitState();
      return;
    }
    const fetchDone = isSeriesFetchDone(this.timeline, this.cursor);
    if (shouldRecoverSeriesProducer({
      disposed: this.disposed,
      failed: this.failedError != null,
      producerRunning: this.producerRunning,
      hardSeeking: this.hardSeeking,
      bufferedAheadSec: this.bufferedAhead(),
      fetchDone,
      unlockIndex: this.unlockIndex,
    })) {
      this.clearFailedError();
      this.bpPaused = false;
      this.kickProducer();
    }
    void this.video.play().catch(() => undefined);
  }

  pause(): void {
    try {
      this.video.pause();
    } catch {
      /* ignore */
    }
  }

  private bufferedEnd(): number {
    const ranges = this.video.buffered;
    if (!ranges || ranges.length <= 0) return 0;
    let end = 0;
    for (let i = 0; i < ranges.length; i += 1) {
      try {
        const value = ranges.end(i);
        if (Number.isFinite(value) && value > end) end = value;
      } catch {
        /* ignore */
      }
    }
    return end;
  }

  private bufferedAhead(): number {
    const current = Number.isFinite(this.video.currentTime) ? this.video.currentTime : 0;
    // 缓冲区间可能跨集连续，取当前时间之后的最大末尾
    const ranges = this.video.buffered;
    if (ranges && ranges.length > 0) {
      for (let i = 0; i < ranges.length; i += 1) {
        try {
          if (current >= ranges.start(i) - 0.05 && current <= ranges.end(i) + 0.05) {
            return Math.max(0, ranges.end(i) - current);
          }
        } catch {
          /* ignore */
        }
      }
    }
    return Math.max(0, this.bufferedEnd() - current);
  }

  private setMediaDuration(seconds: number): void {
    const ms = this.mediaSource;
    if (!ms || ms.readyState !== 'open' || !(seconds > 0)) return;
    try {
      if (!Number.isFinite(ms.duration) || Math.abs(ms.duration - seconds) > 0.25) {
        ms.duration = seconds;
      }
    } catch {
      /* duration is advisory */
    }
  }

  private async fetchWithTimeout(url: string, timeoutMs: number, gen: number): Promise<Response> {
    const ctrl = new AbortController();
    this.fetchAbort = ctrl;
    const onFamilyAbort = () => ctrl.abort();
    this.familyAbort.signal.addEventListener('abort', onFamilyAbort);
    const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const response = await this.fetchImpl(withDramaAuthToken(url), {
        signal: ctrl.signal,
        cache: 'no-store',
      });
      if (gen !== this.gen) throw abortError();
      return response;
    } catch (error) {
      if (gen !== this.gen || this.disposed) throw abortError();
      if (isAbort(error)) throw new DramaSeriesTimeoutError('全剧片段请求超时');
      throw error;
    } finally {
      window.clearTimeout(timer);
      this.familyAbort.signal.removeEventListener('abort', onFamilyAbort);
      if (this.fetchAbort === ctrl) this.fetchAbort = null;
    }
  }

  /** 可被切集/seek/dispose 立即打断的退避等待；等待结束仍需调用方复查 gen。 */
  private waitForRetry(delayMs: number, gen: number): Promise<void> {
    if (gen !== this.gen || this.disposed) return Promise.reject(abortError());
    const ms = Math.max(0, Number.isFinite(delayMs) ? delayMs : 0);
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        window.clearTimeout(timer);
        this.familyAbort.signal.removeEventListener('abort', onAbort);
      };
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (error) reject(error);
        else resolve();
      };
      const onAbort = () => finish(abortError());
      const timer = window.setTimeout(() => finish(), ms);
      this.familyAbort.signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private async waitSourceBufferIdle(sb: SourceBuffer | null): Promise<void> {
    if (!sb || !sb.updating) return;
    await new Promise<void>((resolve) => {
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        sb.removeEventListener('updateend', done);
        sb.removeEventListener('error', done);
        window.clearTimeout(timer);
        resolve();
      };
      const timer = window.setTimeout(done, 3000);
      sb.addEventListener('updateend', done);
      sb.addEventListener('error', done);
    });
  }

  private async ensureSourceBuffer(mime: string, gen: number): Promise<void> {
    if (gen !== this.gen) throw abortError();
    const ms = this.mediaSource;
    if (!ms || ms.readyState !== 'open') throw new Error('MediaSource 未打开');
    if (typeof MediaSource.isTypeSupported === 'function' && !MediaSource.isTypeSupported(mime)) {
      throw new Error(`MSE 不支持编码 ${mime}`);
    }
    if (this.sourceBuffer && this.sourceBufferMime === mime) return;
    if (this.sourceBuffer) {
      await this.waitSourceBufferIdle(this.sourceBuffer);
      if (gen !== this.gen) throw abortError();
      const existing = this.sourceBuffer;
      const changeType = (existing as SourceBuffer & { changeType?: (type: string) => void }).changeType;
      if (typeof changeType === 'function') {
        try {
          changeType.call(existing, mime);
          this.sourceBufferMime = mime;
          this.appendedInit = null;
          try {
            existing.mode = 'segments';
            existing.timestampOffset = 0;
          } catch {
            /* ignore */
          }
          return;
        } catch {
          /* fall through to replace SourceBuffer */
        }
      }
      try {
        ms.removeSourceBuffer(existing);
      } catch {
        /* ignore */
      }
      this.sourceBuffer = null;
      this.sourceBufferMime = '';
      this.appendedInit = null;
      // 给浏览器一个宏任务释放 SourceBuffer 槽位
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    }
    // Chrome 单个 MediaSource 只允许一个 SourceBuffer：removeSourceBuffer 的槽位释放是异步的，
    // 立即 addSourceBuffer 可能报 “reached the limit of SourceBuffer objects”，这里短暂重试。
    let sb: SourceBuffer | null = null;
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 15; attempt += 1) {
      if (gen !== this.gen || this.disposed) throw abortError();
      if (ms.readyState !== 'open') throw new Error('MediaSource 未打开');
      try {
        sb = ms.addSourceBuffer(mime);
        break;
      } catch (error) {
        lastError = error;
        await new Promise<void>((resolve) => window.setTimeout(resolve, 30 * (attempt + 1)));
      }
    }
    if (!sb) {
      throw new Error(`无法创建 SourceBuffer (${mime}): ${lastError instanceof Error ? lastError.message : String(lastError)}`);
    }
    try {
      sb.mode = 'segments';
      sb.timestampOffset = 0;
    } catch {
      /* default */
    }
    this.sourceBuffer = sb;
    this.sourceBufferMime = mime;
    this.appendedInit = null;
  }

  private async appendBytes(bytes: Uint8Array, gen: number, retryOnQuota = true): Promise<void> {
    if (gen !== this.gen) throw abortError();
    let lastRemovalKey = '';
    for (let attempt = 0; attempt < 64; attempt += 1) {
      const sb = this.sourceBuffer;
      if (!sb) throw new Error('SourceBuffer 尚未创建');
      await this.waitSourceBufferIdle(sb);
      if (gen !== this.gen) throw abortError();
      if (!this.sourceBuffer) throw new Error('SourceBuffer 已移除');
      const payload = new Uint8Array(bytes.byteLength);
      payload.set(bytes);
      try {
        await new Promise<void>((resolve, reject) => {
          const onEnd = () => {
            cleanup();
            resolve();
          };
          const onError = () => {
            cleanup();
            reject(new Error('MSE appendBuffer 失败'));
          };
          const cleanup = () => {
            sb.removeEventListener('updateend', onEnd);
            sb.removeEventListener('error', onError);
          };
          sb.addEventListener('updateend', onEnd);
          sb.addEventListener('error', onError);
          try {
            sb.appendBuffer(payload);
          } catch (error) {
            cleanup();
            reject(error);
          }
        });
        if (gen !== this.gen) throw abortError();
        return;
      } catch (error) {
        const name = error && typeof error === 'object' ? (error as { name?: string }).name : '';
        if (!(retryOnQuota && name === 'QuotaExceededError')) throw error;
        const target = this.sourceBuffer;
        if (!target) throw error;
        await this.waitSourceBufferIdle(target);
        if (gen !== this.gen) throw abortError();
        const removeRange = nextQuotaRemovalRange(target.buffered, this.video.currentTime || 0);
        if (!removeRange) throw error;
        const key = `${removeRange.start.toFixed(3)}-${removeRange.end.toFixed(3)}`;
        if (key === lastRemovalKey) throw error;
        lastRemovalKey = key;
        try {
          target.remove(removeRange.start, removeRange.end);
        } catch {
          throw error;
        }
        await this.waitSourceBufferIdle(target);
        if (gen !== this.gen) throw abortError();
      }
    }
    throw new Error('MSE 缓冲回收后仍无法追加片段');
  }

  private async appendInitIfNeeded(bytes: Uint8Array, gen: number): Promise<void> {
    if (this.appendedInit && fmp4InitCompatible(this.appendedInit, bytes)) {
      // 同一条 MSE 时间轴上跨集复用解码配置：跳过重复 init append，避免解码器重配等待下一关键帧。
      return;
    }
    await this.appendBytes(bytes, gen);
    this.appendedInit = bytes.slice();
  }

  private async prepareEpisode(index: number, gen: number): Promise<void> {
    const ep = this.timeline.episodes[index];
    if (!ep) throw new Error('全剧分集不存在');
    let remuxInit: { bytes: Uint8Array; mime: string; duration: number } | null = null;
    try {
      const res = await this.fetchWithTimeout(this.remuxInitUrl(ep.videoId), 12000, gen);
      if (!res.ok && isRetryableDramaHttpStatus(res.status)) {
        throw new DramaSeriesRetryableError(`全剧初始化请求失败（HTTP ${res.status}）`, 'init-http');
      }
      if (res.ok) {
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (gen !== this.gen) throw abortError();
        const headerMime = (res.headers.get('X-Drama-Mime') || '').trim();
        const headerDuration = pickEpisodeTimelineDuration(
          res.headers.get('X-Drama-Video-Duration'),
          res.headers.get('X-Drama-Duration'),
        );
        let mime = headerMime;
        if (!mime) {
          try {
            mime = parseFmp4InitInfo(bytes).mimeCodec;
          } catch {
            mime = '';
          }
        }
        const supported = !!mime && (
          typeof MediaSource.isTypeSupported !== 'function' || MediaSource.isTypeSupported(mime)
        );
        if (supported) {
          remuxInit = {
            bytes,
            mime,
            duration: Number.isFinite(headerDuration) && headerDuration > 0 ? headerDuration : 0,
          };
        }
      }
    } catch (error) {
      if (gen !== this.gen || isAbort(error)) throw abortError();
      // 502/503/429/超时/网络错误交由 produceLoop 原地退避重试，不白白触发整集转码。
      if (isRetryableSeriesError(error)) throw error;
      // init 请求失败时尝试转码兜底（VVC 集的后端 remux init 可能直接拒绝/失败）
      remuxInit = null;
    }
    if (gen !== this.gen) throw abortError();
    if (remuxInit) {
      if (remuxInit.duration > 0 && Math.abs(remuxInit.duration - (this.timeline.episodes[index]?.duration || 0)) > 0.01) {
        const updated = this.updateTimelineDuration(index, remuxInit.duration);
        if (gen !== this.gen) throw abortError();
        void updated;
      }
      await this.ensureSourceBuffer(remuxInit.mime, gen);
      await this.appendInitIfNeeded(remuxInit.bytes, gen);
      this.prepared = { index, mode: 'remux', mime: remuxInit.mime };
      return;
    }
    // WASM 流式转码兜底（worker 内 fetch 源片同样带 token）
    const feeder = new TranscodeFeeder(
      withDramaAuthToken(this.transcodeSourceUrl(ep)),
      this.createWorker,
      this.getTranscodePlan(),
    );
    let init: Awaited<ReturnType<TranscodeFeeder['start']>>;
    try {
      init = await feeder.start();
    } catch (error) {
      feeder.dispose();
      if (gen !== this.gen) throw abortError();
      throw error;
    }
    if (gen !== this.gen) {
      feeder.dispose();
      throw abortError();
    }
    if (init.duration > 0 && Math.abs(init.duration - (this.timeline.episodes[index]?.duration || 0)) > 0.01) {
      this.updateTimelineDuration(index, init.duration);
    }
    await this.ensureSourceBuffer(init.mime, gen);
    await this.appendInitIfNeeded(init.bytes, gen);
    this.prepared = {
      index,
      mode: 'transcode',
      mime: init.mime,
      feeder,
      timescales: init.timescales,
    };
  }

  private updateTimelineDuration(index: number, duration: number): void {
    const current = this.currentTime;
    const updated = updateTimelineForDuration(this.timeline, index, duration, current);
    this.timeline = updated.timeline;
    if (Math.abs(updated.globalTime - current) > 0.05 && isTimeBuffered(this.video.buffered, updated.globalTime)) {
      this.setInternalCurrentTime(updated.globalTime);
    }
    this.setMediaDuration(this.timeline.totalDuration);
  }

  private async fetchRemuxSegment(
    prepared: PreparedEpisode,
    localStart: number,
    base: number,
    windowSec: number,
    gen: number,
  ): Promise<
    | {
        kind: 'segment';
        bytes: Uint8Array;
        episodeEnd: boolean;
        start: number | null;
        end: number | null;
      }
    | { kind: 'episode-end' }
    | { kind: 'retry-empty'; reason: string; code: 'empty-204' | 'empty-body' }
  > {
    const ep = this.timeline.episodes[prepared.index];
    if (!ep) throw new Error('全剧分集不存在');
    const res = await this.fetchWithTimeout(
      this.remuxSegmentUrl(ep.videoId, localStart, base, windowSec),
      15000,
      gen,
    );
    if (gen !== this.gen) throw abortError();
    const decision = decideDramaSegmentResponse(res.status, res.headers);
    if (decision.action === 'episode-end') return { kind: 'episode-end' };
    if (decision.action === 'retry-empty') {
      return { kind: 'retry-empty', reason: decision.reason, code: 'empty-204' };
    }
    if (decision.action === 'error') {
      if (decision.retryable) {
        throw new DramaSeriesRetryableError(
          `全剧片段请求失败（HTTP ${decision.status}）`,
          `http-${decision.status}`,
        );
      }
      throw new Error(`全剧片段请求失败（HTTP ${decision.status}）`);
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (gen !== this.gen) throw abortError();
    if (!bytes.length) {
      return { kind: 'retry-empty', reason: '全剧片段响应体为空', code: 'empty-body' };
    }
    return {
      kind: 'segment',
      bytes,
      episodeEnd: decision.episodeEnd,
      start: decision.segmentStart,
      end: decision.segmentEnd,
    };
  }

  private kickProducer(): void {
    if (this.disposed) return;
    // 失败态只能由 play()/retryProducer()/手动 seek 清除，阻止 tick/timeupdate 无限无退避重试。
    if (this.failedError) return;
    if (this.hardSeeking) {
      this.kickRequested = true;
      return;
    }
    if (this.producerRunning) {
      this.kickRequested = true;
      return;
    }
    this.producerRunning = true;
    void this.produceLoop()
      .catch((error) => {
        if (this.disposed || isAbort(error)) return;
        this.fail(error);
      })
      .finally(() => {
        this.producerRunning = false;
        if (this.kickRequested && !this.disposed) {
          this.kickRequested = false;
          this.kickProducer();
        }
      });
  }

  private async produceLoop(): Promise<void> {
    const gen = this.gen;
    while (!this.disposed && gen === this.gen) {
      if (this.unlockIndex != null) break;
      const ahead = this.bufferedAhead();
      const action = nextSeriesBackpressureState(this.bpPaused, ahead);
      if (action === 'pause') {
        this.bpPaused = true;
      } else if (action === 'resume') {
        this.bpPaused = false;
      }
      if (this.bpPaused) break;

      const plan = planSeriesSegmentRequest(this.timeline, this.cursor, SERIES_SEGMENT_WINDOW_SEC);
      if (plan.blockedUnlockIndex != null) {
        this.cursor = plan.cursor;
        break;
      }
      if (!plan.request) {
        this.cursor = plan.cursor;
        if (plan.done) this.maybeEndOfStream();
        break;
      }
      const request = plan.request;
      this.cursor = plan.cursor;
      let retryAttempt = 0;
      let skipWindow = false;
      for (;;) {
        if (this.disposed || gen !== this.gen) throw abortError();
        try {
          if (!this.prepared || this.prepared.index !== request.episodeIndex) {
            if (this.prepared?.feeder) this.prepared.feeder.dispose();
            this.prepared = null;
            await this.prepareEpisode(request.episodeIndex, gen);
            if (gen !== this.gen) throw abortError();
          }
          const prepared = this.prepared;
          if (!prepared) {
            throw new DramaSeriesRetryableError('全剧供给器尚未就绪', 'no-prepared');
          }
          if (prepared.mode === 'remux') {
            const outcome = await this.fetchRemuxSegment(
              prepared,
              request.localStart,
              request.base,
              request.windowSec,
              gen,
            );
            if (gen !== this.gen) throw abortError();
            if (outcome.kind === 'episode-end') {
              // 204 只有带 X-Drama-Episode-End: 1 才视为本集结束
              this.cursor = { episodeIndex: request.episodeIndex + 1, localStart: 0 };
              this.prepared = null;
              skipWindow = true;
              break;
            }
            if (outcome.kind === 'retry-empty') {
              throw new DramaSeriesRetryableError(outcome.reason, outcome.code);
            }
            await this.appendBytes(outcome.bytes, gen);
            // append 期间可能发生切集/seek（gen 已变），旧生产循环不能再推进游标。
            if (gen !== this.gen) throw abortError();
            if (outcome.episodeEnd) {
              const epDuration = this.timeline.episodes[request.episodeIndex]?.duration || 0;
              const targetEnd = Math.max(epDuration, outcome.end ?? 0, request.localStart);
              if (targetEnd > request.localStart + 1e-6) {
                this.cursor = {
                  episodeIndex: request.episodeIndex,
                  localStart: Math.round(targetEnd * 1000) / 1000,
                };
              } else {
                this.cursor = { episodeIndex: request.episodeIndex + 1, localStart: 0 };
              }
            } else {
              if (outcome.end != null && outcome.end <= request.localStart + 1e-6) {
                // 返回段尾部没有覆盖游标后的未播区间：不能按固定窗口步进跳过内容，先重试
                throw new DramaSeriesRetryableError('全剧片段未覆盖新的未播区间', 'no-progress');
              }
              this.cursor = advanceSeriesFetchCursorTo(
                this.cursor,
                outcome.end,
                request.windowSec,
                outcome.start,
              );
            }
            break;
          }
          const feeder = prepared.feeder;
          if (!feeder) throw new Error('转码供给器缺失');
          const next = await feeder.next();
          if (gen !== this.gen) throw abortError();
          if (next.kind === 'done') {
            this.cursor = { episodeIndex: request.episodeIndex + 1, localStart: 0 };
            feeder.dispose();
            this.prepared = null;
            skipWindow = true;
            break;
          }
          const epStart = this.timeline.episodes[request.episodeIndex]?.start ?? request.base;
          const shifted = offsetFmp4Tfdt(next.bytes, epStart, prepared.timescales);
          await this.appendBytes(shifted, gen);
          if (gen !== this.gen) throw abortError();
          break;
        } catch (error) {
          if (gen !== this.gen || this.disposed || isAbort(error)) throw abortError();
          if (!isRetryableSeriesError(error)) throw error;
          const code = dramaSeriesErrorCode(error);
          if (retryAttempt >= SERIES_MAX_WINDOW_RETRIES) {
            const epDuration = this.timeline.episodes[request.episodeIndex]?.duration || 0;
            if (code === 'empty-204' && canFallbackEmpty204ToNextEpisode(epDuration, request.localStart)) {
              this.cursor = { episodeIndex: request.episodeIndex + 1, localStart: 0 };
              if (this.prepared?.feeder) this.prepared.feeder.dispose();
              this.prepared = null;
              skipWindow = true;
              break;
            }
            throw error;
          }
          await this.waitForRetry(seriesRetryDelayMs(retryAttempt), gen);
          if (gen !== this.gen || this.disposed) throw abortError();
          retryAttempt += 1;
        }
      }
      if (gen !== this.gen) throw abortError();
      if (skipWindow) continue;
      this.noteMediaAppended(gen);
      if (this.cursor.episodeIndex >= this.timeline.episodes.length) {
        this.maybeEndOfStream();
        break;
      }
    }
  }

  private noteMediaAppended(gen: number): void {
    if (gen !== this.gen || this.disposed) return;
    if (this.pendingSeekTarget != null) {
      this.applyPendingSeek();
    }
    this.checkBoundary();
    if (this.unlockIndex == null) this.resolveFirstReady();
    this.emitState();
  }

  private applyPendingSeek(): void {
    const target = this.pendingSeekTarget;
    if (target == null) return;
    this.pendingSeekTarget = null;
    let desired = target;
    const buffered = this.video.buffered;
    if (!isTimeBuffered(buffered, target) && buffered.length > 0) {
      let start = Number.POSITIVE_INFINITY;
      let end = 0;
      for (let i = 0; i < buffered.length; i += 1) {
        try {
          start = Math.min(start, buffered.start(i));
          end = Math.max(end, buffered.end(i));
        } catch {
          /* ignore */
        }
      }
      if (Number.isFinite(start)) {
        desired = Math.max(start, Math.min(target, Math.max(start, end - 0.05)));
      }
    }
    this.setInternalCurrentTime(desired);
    this.resolveSeekWaiters();
  }

  private maybeEndOfStream(): void {
    if (this.eosSent || this.disposed) return;
    const ms = this.mediaSource;
    if (!ms || ms.readyState !== 'open') return;
    if (this.unlockIndex != null) return;
    const plan = planSeriesSegmentRequest(this.timeline, this.cursor);
    if (!plan.done) return;
    if (this.sourceBuffer?.updating || this.producerRunning) {
      // 等当前 append 收尾后再 EOS
      window.setTimeout(() => this.maybeEndOfStream(), 80);
      return;
    }
    try {
      ms.endOfStream();
      this.eosSent = true;
    } catch {
      /* stream may already be closed */
    }
  }

  private checkBoundary(): void {
    if (this.disposed) return;
    const eps = this.timeline.episodes;
    if (!eps.length) return;
    const g = Number.isFinite(this.video.currentTime) ? this.video.currentTime : 0;
    const loc = locateGlobalTime(this.timeline, g);
    let lockedIdx: number | null = null;
    if (loc.episodeIndex >= 0 && eps[loc.episodeIndex]?.needUnlock) {
      lockedIdx = loc.episodeIndex;
    } else if (loc.episodeIndex >= 0 && loc.episodeIndex + 1 < eps.length && eps[loc.episodeIndex + 1].needUnlock) {
      const boundary = eps[loc.episodeIndex + 1].start;
      const bufferedEnd = this.bufferedEnd();
      const ahead = Math.max(0, Math.min(bufferedEnd, boundary) - g);
      // 只有真的缓冲到了下一集边界（或播放位置已贴近边界）才算到达未解锁边界；
      // 不能把集内正常缓冲不足误判成边界。
      const bufferedToBoundary = bufferedEnd >= boundary - 0.06;
      const nearBoundary = g >= boundary - 0.12
        || (bufferedToBoundary && ahead <= 0.15);
      if (nearBoundary) lockedIdx = loc.episodeIndex + 1;
    }
    if (lockedIdx != null) {
      const boundary = eps[lockedIdx].start;
      // 只在该边界已缓冲时贴齐，避免 seek 到未缓冲位置把 MSE 卡在 seeking 状态。
      if (Math.abs(g - boundary) > 0.01 && isTimeBuffered(this.video.buffered, boundary)) {
        this.setInternalCurrentTime(boundary);
      }
      if (!this.video.paused) {
        try {
          this.video.pause();
        } catch {
          /* ignore */
        }
      }
      const changed = this.unlockIndex !== lockedIdx;
      this.unlockIndex = lockedIdx;
      if (changed) this.options.onNeedUnlock?.(lockedIdx, eps[lockedIdx]);
      this.resolveFirstReady();
      return;
    }
    // 不在这里自动清 unlockIndex：用户 seek 到未解锁集时播放头可能仍停在已缓冲的别处，
    // 解锁提示必须保持；所有正常跳转（seekGlobal/playNextUnlocked/hardSeek）都会显式清掉它。
  }

  private fail(error: unknown): void {
    if (this.disposed) return;
    const err = error instanceof Error ? error : new Error(String(error));
    // 进入失败态但不 dispose、不清 cursor/prepared：允许 play()/retryProducer() 从断点重拉。
    this.failedError = err;
    this.rejectReady(err);
    this.rejectSeekWaiters(err);
    this.options.onError?.(err);
  }

  private emitState(): void {
    if (this.disposed) return;
    const g = Number.isFinite(this.video.currentTime) ? this.video.currentTime : 0;
    const loc = locateGlobalTime(this.timeline, g);
    const ep = loc.episodeIndex >= 0 ? this.timeline.episodes[loc.episodeIndex] : null;
    const state: SeriesEngineState = {
      globalTime: g,
      duration: this.timeline.totalDuration,
      episodeIndex: loc.episodeIndex,
      episodeNumber: ep?.index || (loc.episodeIndex + 1),
      episodeVideoId: ep?.videoId || '',
      episodeTitle: ep?.title || '',
      episodeStart: ep?.start || 0,
      episodeDuration: ep?.duration || 0,
      localTime: loc.localTime,
      playing: !this.video.paused && !this.video.ended,
      bufferedEnd: this.bufferedEnd(),
      buffering: this.video.readyState < 3 && !this.video.paused,
      unlockIndex: this.unlockIndex,
      ended: this.video.ended,
    };
    this.lastState = state;
    this.options.onState?.(state);
    if (state.episodeIndex !== this.lastEmittedEpisode && state.episodeIndex >= 0 && ep) {
      this.lastEmittedEpisode = state.episodeIndex;
      this.options.onEpisodeChange?.(state.episodeIndex, ep, state.localTime);
    }
  }

  /** 跳到全剧全局位置 G。未解锁集：跳到该集起点并 pause + onNeedUnlock。 */
  async seekGlobal(globalSec: number): Promise<void> {
    if (this.disposed) return;
    // 手动跳转也是恢复动作：清失败态并允许后续 kickProducer 生效。
    this.clearFailedError();
    const target = clamp(Number.isFinite(globalSec) ? globalSec : 0, 0, this.timeline.totalDuration);
    const loc = locateGlobalTime(this.timeline, target);
    if (loc.episodeIndex < 0) return;
    const ep = this.timeline.episodes[loc.episodeIndex];
    if (ep.needUnlock) {
      this.unlockIndex = loc.episodeIndex;
      try {
        this.video.pause();
      } catch {
        /* ignore */
      }
      // 只有该位置已缓冲时才把播放头落到集起点；未缓冲时保持当前位置，避免挂起 seek 卡住 MSE。
      if (isTimeBuffered(this.video.buffered, ep.start)) {
        if (Math.abs(this.video.currentTime - ep.start) > 0.01) this.setInternalCurrentTime(ep.start);
      }
      this.options.onNeedUnlock?.(loc.episodeIndex, ep);
      this.emitState();
      return;
    }
    if (this.unlockIndex != null) this.unlockIndex = null;
    if (isTimeBuffered(this.video.buffered, target)) {
      this.setInternalCurrentTime(target);
      this.emitState();
      this.kickProducer();
      return;
    }
    const wasPlaying = !this.video.paused && !this.video.ended;
    const clampedLocal = Math.min(loc.localTime, Math.max(0, ep.duration - 0.05));
    await this.hardSeek(loc.episodeIndex, clampedLocal, target, wasPlaying);
  }

  async seekEpisode(videoId: string, localSec = 0): Promise<void> {
    const idx = findEpisodeIndex(this.timeline, videoId);
    if (idx < 0) return;
    const ep = this.timeline.episodes[idx];
    const local = clamp(Number(localSec) || 0, 0, ep.duration);
    await this.seekGlobal(ep.start + local);
  }

  /** 跳过当前未解锁集，跳到并播放下一已解锁集；没有下一已解锁集返回 -1。 */
  async playNextUnlocked(): Promise<number> {
    const from = this.unlockIndex != null
      ? this.unlockIndex + 1
      : locateGlobalTime(this.timeline, this.currentTime).episodeIndex + 1;
    const idx = findUnlockedEpisodeIndex(this.timeline.episodes, from);
    if (idx < 0) return -1;
    const ep = this.timeline.episodes[idx];
    await this.seekGlobal(ep.start);
    this.play();
    return idx;
  }

  private async hardSeek(
    episodeIndex: number,
    localStart: number,
    targetGlobal: number,
    wasPlaying: boolean,
  ): Promise<void> {
    this.hardSeeking = true;
    this.kickRequested = false;
    this.failedError = null;
    this.gen += 1;
    syncSeriesPlaybackRate(this.video, this.preferredPlaybackRate());
    const gen = this.gen;
    this.abortFetch();
    this.bpPaused = false;
    this.eosSent = false;
    this.unlockIndex = null;
    if (this.prepared?.feeder) this.prepared.feeder.dispose();
    this.prepared = null;
    const old = this.sourceBuffer;
    if (old) {
      await this.waitSourceBufferIdle(old);
      if (gen !== this.gen || this.disposed) return;
      try {
        // 复用同一个 SourceBuffer 清空旧 buffered：Chrome 的 MediaSource 同时只允许一个
        // SourceBuffer，removeSourceBuffer 后立即 addSourceBuffer 会报达到上限。
        old.remove(0, 1e9);
        await this.waitSourceBufferIdle(old);
        if (gen !== this.gen || this.disposed) return;
      } catch {
        try {
          this.mediaSource?.removeSourceBuffer(old);
        } catch {
          /* ignore */
        }
        this.sourceBuffer = null;
        this.sourceBufferMime = '';
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      }
    }
    this.cursor = { episodeIndex, localStart: Math.max(0, localStart) };
    this.pendingSeekTarget = targetGlobal;
    const wait = this.waitForPendingSeek(gen, 20000);
    this.hardSeeking = false;
    this.kickProducer();
    try {
      await wait;
    } catch (error) {
      if (gen === this.gen) {
        this.hardSeeking = false;
        throw error;
      }
      return;
    }
    if (gen !== this.gen || this.disposed) return;
    if (wasPlaying) {
      try {
        await this.video.play();
      } catch {
        /* ignore */
      }
    }
    this.emitState();
  }

  private abortFetch(): void {
    const ctrl = this.fetchAbort;
    this.fetchAbort = null;
    if (ctrl) {
      try {
        ctrl.abort();
      } catch {
        /* ignore */
      }
    }
    this.familyAbort.abort();
    this.familyAbort = new AbortController();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.gen += 1;
    if (this.tickTimer != null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = undefined;
    }
    this.abortFetch();
    if (this.prepared?.feeder) this.prepared.feeder.dispose();
    this.prepared = null;
    this.unbindVideoEvents();
    this.rejectReady(abortError());
    this.rejectSeekWaiters(abortError());
    try {
      this.video.pause();
    } catch {
      /* ignore */
    }
    if (this.objectUrl) {
      try {
        URL.revokeObjectURL(this.objectUrl);
      } catch {
        /* ignore */
      }
      this.objectUrl = '';
    }
    try {
      this.video.removeAttribute('src');
      this.video.load();
    } catch {
      /* ignore */
    }
    this.sourceBuffer = null;
    this.mediaSource = null;
  }
}
