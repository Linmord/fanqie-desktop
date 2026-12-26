import {
  readDramaPlayerPrefs,
  resolveCurrentDramaTranscodePlan,
  type DramaRatio,
} from './playbackPrefs';
import { needsDramaH264Transcode } from './dramaTranscode';
import { withDramaAuthToken } from './dramaQuality';
import {
  bufferedAheadSeconds,
  isTimeBuffered,
  nextStreamFlowState,
  parseFmp4InitInfo,
} from './dramaMseUtils';

export { nativeHevcPlaybackSupported } from './dramaTranscode';

export interface DramaPipPlayer {
  /** 当前播放位置，秒（与 DramaMediaElement 一致，方便页内浮窗直接读取） */
  currentTime: number;
  duration: number;
  paused: boolean;
  ended: boolean;
  volume: number;
  muted: boolean;
  play(): Promise<void>;
  pause(): void;
  load(): void;
  seek(sec: number): void;
  setVolume(v: number): void;
  setMuted(m: boolean): void;
  setRate(r: number): void;
  dispose(): void;
  detachVideo(): void;
  on(event: string, listener: () => void): void;
  clearListeners(): void;
}

export interface DramaMediaHandlers {
  onLoadedMetadata?: () => void;
  /** 视频固有宽高变化（如全剧 MSE 换集/换源触发 resize） */
  onVideoResize?: () => void;
  onCanPlay?: () => void;
  onPlay?: () => void;
  onPause?: () => void;
  onEnded?: () => void;
  onTimeUpdate?: () => void;
  onError?: () => void;
  onTranscodeProgress?: (percent: number | null) => void;
  /** 浏览器侧下一集预热真正就绪（首帧数据已可播）时通知。 */
  onPrewarmReady?: (source: string) => void;
  /** 浏览器侧下一集预热重试耗尽后通知。 */
  onPrewarmError?: (source: string) => void;
}

export interface DramaMediaElement {
  currentTime: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly ended: boolean;
  playbackRate: number;
  volume: number;
  muted: boolean;
  readonly style: { objectFit: string };
  readonly parentElement: HTMLElement | null;
  play(): Promise<void>;
  pause(): void;
  load(): void;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
  closest(selector: string): Element | null;
  getVideoElement?(): HTMLVideoElement | null;
}

type DramaSlideDirection = 'up' | 'down';

const BVC2_WORKER_URL = '/workers/bvc2-worker.js';
const BVC2_CRF = 31;
const BVC2_STREAM_CRF = 27;
const BVC2_PRESET = 0;
const PREWARM_READY_TIMEOUT_MS = 15000;
const PREWARM_RETRY_DELAYS_MS = [2000, 5000] as const;

type WorkerMessage =
  | { type: 'log'; message?: string }
  | { type: 'progress'; id: number; percent: number; seconds: number; duration: number }
  | { type: 'done'; id: number; buffer: ArrayBuffer }
  | { type: 'error'; id: number; message?: string }
  | {
      type: 'stream-init';
      id: number;
      data: ArrayBuffer;
      codec?: string;
      videoCodec?: string;
      hasAudio?: boolean;
      width?: number;
      height?: number;
      duration?: number;
      startTime?: number;
    }
  | { type: 'stream-segment'; id: number; data: ArrayBuffer; startTime?: number; endTime?: number }
  | { type: 'stream-progress'; id: number; percent: number; seconds: number; duration: number }
  | {
      type: 'stream-done';
      id: number;
      totalBytes: number;
      duration?: number;
      complete?: boolean;
      buffer?: ArrayBuffer;
    }
  | { type: 'stream-error'; id: number; message?: string };

function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(1, Math.max(0, value));
}

function clampRate(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  return Math.min(3, Math.max(0.5, value));
}

function normalizeRatio(value: string): DramaRatio {
  return value === 'cover' || value === 'fill' ? value : 'contain';
}

function isAbortError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: string }).name === 'AbortError';
}

function isDramaStream(url: URL): boolean {
  return url.pathname.startsWith('/drama-stream/');
}

function rawSourceUrl(url: URL): string {
  if (!isDramaStream(url)) return url.href;
  const raw = new URL(url.href);
  raw.pathname = raw.pathname.replace(/^\/drama-stream\//, '/drama-source/');
  // 保留 hevc 选档参数：/drama-source 与 /drama-stream 必须选到同一编码版本，
  // 否则 HEAD 探测到 HEVC/H.264 后，worker 实际拉取的原始流可能不是同一档。
  return raw.href;
}

function dramaTarget(url: URL): { id: string; quality: string } | null {
  if (!isDramaStream(url)) return null;
  const rawId = url.pathname.slice('/drama-stream/'.length);
  let id = rawId;
  try {
    id = decodeURIComponent(rawId);
  } catch {
    /* keep raw id */
  }
  id = id.replace(/\.mp4$/i, '');
  if (!id) return null;
  return { id, quality: url.searchParams.get('q') || '' };
}

export class DramaPipPlayerImpl implements DramaPipPlayer {
  private readonly video: HTMLVideoElement;
  private readonly signals = new AbortController();
  private rate = 1;
  private destroyed = false;
  private loadSeq = 0;

  constructor(onProgress: (percent: number | null) => void) {
    const signals = this.signals;
    const video = document.createElement('video');
    video.className = 'drama-video';
    video.playsInline = true;
    video.preload = 'auto';
    video.controls = false;
    video.style.width = '100%';
    video.style.height = '100%';
    video.style.display = 'block';
    video.style.background = 'transparent';
    // 允许浏览器原生视频画中画（浏览器模式用系统/浏览器自带的小窗）。
    video.disablePictureInPicture = false;
    this.video = video;
    const signal = signals.signal;
    video.addEventListener('playing', () => this.emit('playing'), { signal });
    video.addEventListener('play', () => this.emit('played'), { signal });
    video.addEventListener('pause', () => this.emit('paused'), { signal });
    video.addEventListener('ended', () => this.emit('ended'), { signal });
    video.addEventListener('seeking', () => this.emit('seeking'), { signal });
    video.addEventListener('seeked', () => this.emit('seeked'), { signal });
    video.addEventListener('volumechange', () => this.emit('volumeChange'), { signal });
    video.addEventListener('error', () => { this.emitError(); }, { signal });
    void onProgress;
  }

  get currentTime(): number {
    const v = this.video.currentTime;
    return Number.isFinite(v) ? v : 0;
  }
  get duration(): number {
    const d = this.video.duration;
    return Number.isFinite(d) && d > 0 ? d : 0;
  }
  get paused(): boolean { return this.video.paused; }
  get ended(): boolean { return this.video.ended; }
  get volume(): number { return this.video.volume; }
  get muted(): boolean { return this.video.muted; }

  play(): Promise<void> {
    const p = this.video.play();
    return p.catch((err: unknown) => {
      if (isAbortError(err)) return undefined;
      if (err && typeof err === 'object' && (err as { name?: string }).name === 'NotAllowedError') return undefined;
      throw err;
    });
  }
  pause(): void { try { this.video.pause(); } catch { /* ignore */ } }
  load(): void { /* 浮窗播放器由 loadSource 驱动 */ }
  seek(sec: number): void { try { this.video.currentTime = Math.max(0, sec); } catch { /* ignore */ } }
  setVolume(v: number): void { try { this.video.volume = clampVolume(v); } catch { /* ignore */ } }
  setMuted(m: boolean): void { try { this.video.muted = !!m; } catch { /* ignore */ } }
  setRate(r: number): void {
    this.rate = clampRate(r);
    try {
      // defaultPlaybackRate 一并设上：load() 会按规范把 playbackRate 重置回 default，
      // 只设 playbackRate 的话换源/重建后倍速就丢回 1x。
      this.video.defaultPlaybackRate = this.rate;
      this.video.playbackRate = this.rate;
    } catch { /* ignore */ }
  }

  /** 浮窗专用：直接用原生 source 起播，不走 worker 转码链路之外的逻辑。 */
  loadSource(source: string): Promise<void> {
    const seq = ++this.loadSeq;
    this.video.src = source;
    this.video.load();
    this.setRate(this.rate);
    return this.waitMetadata(seq);
  }

  getVideoElement(): HTMLVideoElement { return this.video; }

  /** 供上层把原生 video 迁回主播放器舞台时调用 */
  detachVideo(): void {
    try { this.video.pause(); } catch { /* ignore */ }
    this.video.remove();
  }

  dispose(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.signals.abort();
    try { this.video.pause(); this.video.removeAttribute('src'); this.video.load(); } catch { /* ignore */ }
    this.video.remove();
  }

  private listeners = new Map<string, Set<() => void>>();
  on(event: string, listener: () => void): void {
    let set = this.listeners.get(event);
    if (!set) { set = new Set(); this.listeners.set(event, set); }
    set.add(listener);
  }
  clearListeners(): void { this.listeners.clear(); }
  private emit(type: string): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of [...set]) { try { fn(); } catch { /* ignore */ } }
  }
  private emitError(): void { this.emit('error'); }
  private waitMetadata(seq: number): Promise<void> {
    const video = this.video;
    if (video.error) return Promise.reject(new Error(`video error ${video.error.code}`));
    if (video.readyState >= 1 && video.videoWidth > 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const abort = new AbortController();
      const cleanup = () => { abort.abort(); window.clearTimeout(timer); };
      const finish = (err?: Error) => { cleanup(); if (err) reject(err); else if (!this.destroyed && seq === this.loadSeq) resolve(); else reject(new DOMException('Aborted', 'AbortError')); };
      const timer = window.setTimeout(() => finish(new Error('video metadata timeout')), 30000);
      const signal = abort.signal;
      video.addEventListener('loadedmetadata', () => finish(), { once: true, signal });
      video.addEventListener('error', () => finish(new Error(`video error ${video.error?.code || 0}`)), { once: true, signal });
    });
  }
}


interface MseStreamCallbacks {
  onProgress: (percent: number | null) => void;
  onFatal: (err: Error) => void;
  onUpload: (target: { id: string; quality: string }, buffer: ArrayBuffer) => void;
}

interface MseQueueEntry {
  kind: 'init' | 'segment';
  bytes: Uint8Array;
}

function asError(err: unknown): Error {
  if (err instanceof Error) return err;
  return new Error(String(err || 'stream error'));
}

/**
 * 单次 MSE 流式转码会话：MediaSource + SourceBuffer 串行 append、背压、结束与上传。
 * 失败发生在首段可播之前时 start() 返回 false，由调用方回退到整集转码。
 */
class MseStreamSession {
  private readonly video: HTMLVideoElement;
  private readonly input: string;
  private readonly target: { id: string; quality: string } | null;
  private readonly jobId: number;
  private readonly startTime: number;
  private readonly callbacks: MseStreamCallbacks;
  private readonly threadScale: number;

  private worker: Worker | null = null;
  private mediaSource: MediaSource | null = null;
  private sourceBuffer: SourceBuffer | null = null;
  private readonly abort = new AbortController();
  private queue: MseQueueEntry[] = [];
  private appending = false;
  private pendingRemoval = false;
  private mediaAppended = false;
  private workerDone = false;
  private endOfStreamSent = false;
  private sourceOpen = false;
  private info: { codec: string; duration: number; startTime: number; width: number; height: number } | null = null;
  private readySettled = false;
  private resolveReady: ((ok: boolean) => void) | null = null;
  private producerPaused = false;
  private flowTimer: number | undefined;
  private timeoutTimer: number | undefined;
  private objectUrl = '';
  private disposed = false;

  constructor(
    video: HTMLVideoElement,
    input: string,
    target: { id: string; quality: string } | null,
    jobId: number,
    startTime: number,
    callbacks: MseStreamCallbacks,
    threadScale = 1,
  ) {
    this.video = video;
    this.input = input;
    this.target = target;
    this.jobId = jobId;
    this.startTime = startTime > 0 ? startTime : 0;
    this.callbacks = callbacks;
    this.threadScale = Math.max(0.25, Math.min(1, threadScale));
  }

  get duration(): number {
    if (this.info && this.info.duration > 0) return this.info.duration;
    return 0;
  }

  bufferedStart(): number {
    const ranges = this.sourceBuffer?.buffered ?? this.video.buffered;
    try {
      if (ranges && ranges.length > 0) return ranges.start(0);
    } catch {
      /* ignore */
    }
    return this.startTime;
  }

  isTimeBuffered(seconds: number): boolean {
    const ranges = this.sourceBuffer?.buffered ?? this.video.buffered;
    return isTimeBuffered(ranges, seconds);
  }

  start(): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      this.resolveReady = resolve;
      if (typeof MediaSource === 'undefined') {
        this.settleReady(false);
        return;
      }
      try {
        const ms = new MediaSource();
        this.mediaSource = ms;
        this.objectUrl = URL.createObjectURL(ms);
        const signal = this.abort.signal;
        ms.addEventListener('sourceopen', () => this.handleSourceOpen(), { once: true, signal });
        ms.addEventListener('sourceclose', () => {
          if (!this.readySettled) this.fail(new Error('MediaSource closed'));
        }, { signal });
        this.video.addEventListener('loadedmetadata', () => this.handleVideoMetadata(), { signal });
        this.video.addEventListener('canplay', () => this.maybeSettleReady(), { signal });
        this.video.addEventListener('error', () => this.handleVideoError(), { signal });
        this.video.src = this.objectUrl;
        this.video.load();

        this.timeoutTimer = window.setTimeout(() => {
          if (!this.readySettled) this.fail(new Error('流式转码起播超时'));
        }, 45000);

        const worker = new Worker(BVC2_WORKER_URL, { type: 'module' });
        this.worker = worker;
        worker.onmessage = (event: MessageEvent<WorkerMessage>) => this.handleMessage(event.data);
        worker.onerror = (event) => this.fail(new Error(event.message || 'bvc2 stream worker failed'));
        worker.onmessageerror = () => this.fail(new Error('bvc2 stream worker message error'));
        const corePlan = resolveCurrentDramaTranscodePlan();
        const cores = Math.max(1, Math.floor(corePlan.effectiveCores * this.threadScale));
        const decodeThreads = Math.max(1, Math.floor(corePlan.decode * this.threadScale));
        const encodeThreads = Math.max(1, Math.floor(corePlan.encode * this.threadScale));
        worker.postMessage({
          type: 'stream-transcode',
          id: this.jobId,
          source: this.input,
          crf: BVC2_STREAM_CRF,
          preset: BVC2_PRESET,
          startTime: this.startTime,
          cores,
          decodeThreads,
          encodeThreads,
        });
        this.flowTimer = window.setInterval(() => this.checkBackpressure(), 300);
      } catch (err) {
        this.fail(asError(err));
      }
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.abort.abort();
    if (this.timeoutTimer != null) {
      window.clearTimeout(this.timeoutTimer);
      this.timeoutTimer = undefined;
    }
    if (this.flowTimer != null) {
      window.clearInterval(this.flowTimer);
      this.flowTimer = undefined;
    }
    const worker = this.worker;
    this.worker = null;
    if (worker) {
      try {
        worker.postMessage({ type: 'stream-control', id: this.jobId, action: 'cancel' });
      } catch {
        /* ignore */
      }
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      try {
        worker.terminate();
      } catch {
        /* ignore */
      }
    }
    if (this.objectUrl) {
      try {
        URL.revokeObjectURL(this.objectUrl);
      } catch {
        /* ignore */
      }
      this.objectUrl = '';
    }
    this.queue = [];
    this.sourceBuffer = null;
    this.mediaSource = null;
  }

  private settleReady(ok: boolean): void {
    if (this.readySettled) return;
    this.readySettled = true;
    if (this.timeoutTimer != null) {
      window.clearTimeout(this.timeoutTimer);
      this.timeoutTimer = undefined;
    }
    if (ok) this.callbacks.onProgress(null);
    const resolve = this.resolveReady;
    this.resolveReady = null;
    resolve?.(ok);
  }

  private fail(err: Error): void {
    if (this.disposed) return;
    const wasReady = this.readySettled;
    if (!wasReady) {
      this.dispose();
      this.settleReady(false);
    } else {
      this.dispose();
      this.callbacks.onFatal(err);
    }
  }

  private handleVideoError(): void {
    if (this.disposed) return;
    const code = this.video.error?.code || 0;
    this.fail(new Error(`video error ${code}`));
  }

  private handleVideoMetadata(): void {
    if (this.disposed) return;
    this.applyDuration();
    this.maybeSettleReady();
  }

  private applyDuration(): void {
    const ms = this.mediaSource;
    const info = this.info;
    if (!ms || !info || ms.readyState !== 'open' || !(info.duration > 0)) return;
    try {
      if (!Number.isFinite(ms.duration) || ms.duration <= 0 || Math.abs(ms.duration - info.duration) > 0.5) {
        ms.duration = info.duration;
      }
    } catch {
      /* duration is advisory; buffered end will still extend the timeline */
    }
  }

  private handleSourceOpen(): void {
    if (this.disposed) return;
    this.sourceOpen = true;
    this.applyDuration();
    this.createSourceBuffer();
  }

  private createSourceBuffer(): void {
    if (this.disposed || this.sourceBuffer || !this.sourceOpen || !this.mediaSource || !this.info) return;
    const mime = this.info.codec;
    if (typeof MediaSource.isTypeSupported === 'function' && !MediaSource.isTypeSupported(mime)) {
      this.fail(new Error(`MSE 不支持编码 ${mime}`));
      return;
    }
    let sb: SourceBuffer;
    try {
      sb = this.mediaSource.addSourceBuffer(mime);
    } catch (err) {
      this.fail(asError(err));
      return;
    }
    try {
      sb.mode = 'segments';
    } catch {
      /* default */
    }
    const offset = this.info.startTime > 0 ? this.info.startTime : this.startTime;
    if (offset > 0) {
      try {
        // 转码输出 fMP4 的 tfdt 从 0 开始；seek 重启时用 timestampOffset 对齐到目标时间轴。
        sb.timestampOffset = offset;
      } catch {
        /* ignore */
      }
    }
    this.sourceBuffer = sb;
    const signal = this.abort.signal;
    sb.addEventListener('updateend', () => this.handleUpdateEnd(), { signal });
    sb.addEventListener('error', () => this.fail(new Error('SourceBuffer error')), { signal });
    this.applyDuration();
    this.pumpAppend();
  }

  private handleMessage(data: WorkerMessage | undefined): void {
    if (this.disposed || !data) return;
    if (!('id' in data) || data.id !== this.jobId) return;
    if (data.type === 'stream-init') {
      const bytes = new Uint8Array(data.data);
      let mimeCodec = data.codec || '';
      try {
        mimeCodec = parseFmp4InitInfo(bytes).mimeCodec;
      } catch {
        /* fall back to worker-provided codec string */
      }
      if (!mimeCodec) {
        this.fail(new Error('无法解析 fMP4 编码信息'));
        return;
      }
      this.info = {
        codec: mimeCodec,
        duration: Number(data.duration) || 0,
        startTime: Number.isFinite(Number(data.startTime)) ? Number(data.startTime) : this.startTime,
        width: Number(data.width) || 0,
        height: Number(data.height) || 0,
      };
      this.queue.push({ kind: 'init', bytes });
      this.applyDuration();
      this.createSourceBuffer();
      this.pumpAppend();
      return;
    }
    if (data.type === 'stream-segment') {
      this.queue.push({ kind: 'segment', bytes: new Uint8Array(data.data) });
      this.pumpAppend();
      return;
    }
    if (data.type === 'stream-progress') {
      if (!this.readySettled) {
        this.callbacks.onProgress(Math.max(0, Math.min(100, Math.round(Number(data.percent) || 0))));
      }
      return;
    }
    if (data.type === 'stream-done') {
      this.workerDone = true;
      if (this.flowTimer != null) {
        window.clearInterval(this.flowTimer);
        this.flowTimer = undefined;
      }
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
      // 只有从头完整转码的结果才能作为整集缓存上传；seek 重启产生的后半段不能覆盖缓存。
      if (data.buffer && this.target && this.startTime === 0) {
        this.callbacks.onUpload(this.target, data.buffer);
      }
      if (!this.readySettled && !this.mediaAppended && this.queue.every((item) => item.kind === 'init')) {
        this.fail(new Error('流式转码未产出媒体分段'));
        return;
      }
      this.pumpAppend();
      return;
    }
    if (data.type === 'stream-error') {
      this.fail(new Error(data.message || 'stream transcode failed'));
    }
  }

  private pumpAppend(): void {
    if (this.disposed) return;
    const sb = this.sourceBuffer;
    if (!sb || sb.updating || this.appending || this.pendingRemoval) return;
    const next = this.queue[0];
    if (!next) {
      if (this.workerDone && this.mediaAppended && !this.endOfStreamSent) {
        this.endOfStreamSent = true;
        try {
          if (this.mediaSource && this.mediaSource.readyState === 'open') this.mediaSource.endOfStream();
        } catch {
          /* stream may already be closed */
        }
      }
      return;
    }
    this.appending = true;
    try {
      const payload = new Uint8Array(next.bytes.byteLength);
      payload.set(next.bytes);
      sb.appendBuffer(payload);
    } catch (err) {
      this.appending = false;
      this.handleAppendError(err);
    }
  }

  private handleUpdateEnd(): void {
    if (this.disposed) return;
    if (this.pendingRemoval) {
      this.pendingRemoval = false;
      this.pumpAppend();
      return;
    }
    this.appending = false;
    const done = this.queue.shift();
    if (done && done.kind === 'segment') this.mediaAppended = true;
    this.maybeSettleReady();
    this.checkBackpressure();
    this.pumpAppend();
  }

  private handleAppendError(err: unknown): void {
    const sb = this.sourceBuffer;
    const current = this.video.currentTime || 0;
    const quota = err && typeof err === 'object' && (err as { name?: string }).name === 'QuotaExceededError';
    if (quota && sb && !sb.updating) {
      try {
        const buffered = sb.buffered;
        if (buffered.length > 0 && current > 5 && buffered.start(0) < current - 5) {
          this.pendingRemoval = true;
          sb.remove(buffered.start(0), current - 5);
          return;
        }
      } catch {
        /* fall through to failure */
      }
    }
    this.fail(asError(err));
  }

  private maybeSettleReady(): void {
    if (this.disposed || this.readySettled) return;
    if (!this.mediaAppended) return;
    if (this.video.readyState >= 1 || this.video.videoWidth > 0) {
      this.settleReady(true);
    }
  }

  private postControl(action: 'pause' | 'resume', bufferedAheadSec: number): void {
    const worker = this.worker;
    if (!worker) return;
    try {
      worker.postMessage({ type: 'stream-control', id: this.jobId, action, bufferedAheadSec });
    } catch {
      /* ignore */
    }
  }

  private checkBackpressure(): void {
    if (this.disposed || this.workerDone) return;
    const ranges = this.sourceBuffer?.buffered ?? this.video.buffered;
    const current = Math.max(this.video.currentTime || 0, this.info?.startTime ?? this.startTime);
    const ahead = bufferedAheadSeconds(ranges, current);
    const action = nextStreamFlowState(this.producerPaused, ahead);
    if (action === 'pause') {
      this.producerPaused = true;
      this.postControl('pause', ahead);
    } else if (action === 'resume') {
      this.producerPaused = false;
      this.postControl('resume', ahead);
    }
  }
}

class NativeVideoPlayer {
  readonly video: HTMLVideoElement;
  private readonly onProgress: (percent: number | null) => void;
  private readonly abort = new AbortController();
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  private worker: Worker | null = null;
  private workerCancel: (() => void) | null = null;
  private workerJob = 0;
  private streamSession: MseStreamSession | null = null;
  private loadSeq = 0;
  private blobUrl = '';
  private source = '';
  private loaded = false;
  private destroyed = false;
  private firstFrameEmitted = false;
  private pendingFrame = false;
  private loadCancel: (() => void) | null = null;
  private transcodeAttempted = false;
  private prewarmMode: boolean;

  constructor(onProgress: (percent: number | null) => void, options: { prewarm?: boolean } = {}) {
    this.onProgress = onProgress;
    this.prewarmMode = !!options.prewarm;
    const video = document.createElement('video');
    video.className = 'drama-video';
    video.playsInline = true;
    video.preload = 'auto';
    video.controls = false;
    // 允许浏览器原生视频画中画：浏览器模式点画中画直接弹原生小窗，桌面壳仍走 goPipOpen 独立窗口。
    video.disablePictureInPicture = false;
    video.style.width = '100%';
    video.style.height = '100%';
    video.style.display = 'block';
    video.style.background = 'transparent';
    this.video = video;

    const signal = this.abort.signal;
    video.addEventListener('playing', () => this.emit('playing'), { signal });
    video.addEventListener('play', () => this.emit('played'), { signal });
    video.addEventListener('pause', () => this.emit('paused'), { signal });
    video.addEventListener('ended', () => this.emit('ended'), { signal });
    video.addEventListener('seeking', () => this.emit('seeking'), { signal });
    video.addEventListener('seeked', () => this.emit('seeked'), { signal });
    video.addEventListener('volumechange', () => this.emit('volumeChange'), { signal });
    video.addEventListener('canplay', () => {
      this.pendingFrame = true;
      this.flushFirstFrame();
    }, { signal });
    video.addEventListener('loadeddata', () => {
      this.pendingFrame = true;
      this.flushFirstFrame();
    }, { signal });
    video.addEventListener('error', () => {
      void this.handleVideoError();
    }, { signal });
  }

  get currentTime(): number {
    const value = this.video.currentTime;
    return Number.isFinite(value) ? value * 1000 : 0;
  }

  getStatus(): number {
    if (this.video.ended) return 7;
    if (!this.video.paused) return 6;
    return this.loaded ? 9 : 0;
  }

  getDuration(): number {
    const value = this.video.duration;
    if (Number.isFinite(value) && value > 0) return value * 1000;
    const fallback = this.streamSession?.duration ?? 0;
    return fallback > 0 ? fallback * 1000 : 0;
  }

  getStats(): { width: number; height: number } {
    return { width: this.video.videoWidth || 0, height: this.video.videoHeight || 0 };
  }

  hasRenderableFrame(): boolean {
    return this.firstFrameEmitted || (this.loaded && this.video.readyState >= 2);
  }

  on(event: string, listener: (...args: unknown[]) => void): void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
  }

  clearListeners(): void {
    this.listeners.clear();
  }

  setPlaybackRate(rate: number): void {
    try {
      const next = clampRate(rate);
      // 原地复用同一个 <video> 换源时，load() 会按规范把 playbackRate 重置回 defaultPlaybackRate。
      this.video.defaultPlaybackRate = next;
      this.video.playbackRate = next;
    } catch {
      /* ignore */
    }
  }

  setVolume(volume: number): void {
    try {
      this.video.volume = clampVolume(volume);
    } catch {
      /* ignore */
    }
  }

  getVolume(): number {
    return this.video.volume;
  }

  resize(_width: number, _height: number): void {}

  /**
   * 预热播放器被正式切集接管后退出「后台预热限制模式」：
   * 之后整集兜底、seek 重启新建的流式会话都会按普通全核计划执行。
   * 注意已经启动的 MseStreamSession 线程数在 worker 启动时已经固定，
   * 会继续保持启动时的半核预算直到该会话结束（避免中途重启丢失已预热的缓冲）。
   */
  promoteFromPrewarm(): void {
    this.prewarmMode = false;
  }

  async load(source: string): Promise<void> {
    const seq = ++this.loadSeq;
    // 取消上一轮还没结束的 metadata 等待，避免旧 loadedmetadata / 超时回调串到新源。
    this.loadCancel?.();
    this.loadCancel = null;
    this.workerCancel?.();
    this.workerCancel = null;
    try {
      this.worker?.terminate();
    } catch {
      /* ignore */
    }
    this.worker = null;
    this.disposeStreaming();
    this.source = source;
    this.loaded = false;
    this.firstFrameEmitted = false;
    this.pendingFrame = false;
    this.transcodeAttempted = false;
    this.revokeBlob();
    this.onProgress(null);

    const url = new URL(source, window.location.href);
    if (isDramaStream(url)) {
      const response = await fetch(withDramaAuthToken(url.href), {
        method: 'HEAD',
        cache: 'no-store',
        signal: this.abort.signal,
      });
      if (this.destroyed || seq !== this.loadSeq) throw new DOMException('Aborted', 'AbortError');
      if (!response.ok) {
        throw new Error(`video source failed (${response.status})`);
      }
      const codec = (response.headers.get('X-Drama-Codec') || '').trim().toLowerCase();
      if (needsDramaH264Transcode(codec)) {
        let streamed = false;
        try {
          streamed = await this.useStreamingTranscodedSource(url, seq);
        } catch (err) {
          if (isAbortError(err)) throw err;
          streamed = false;
        }
        if (this.destroyed || seq !== this.loadSeq) throw new DOMException('Aborted', 'AbortError');
        if (!streamed) {
          if (this.prewarmMode) throw new Error('stream prewarm unavailable');
          await this.useTranscodedSource(url, seq);
        }
        if (this.destroyed || seq !== this.loadSeq) throw new DOMException('Aborted', 'AbortError');
        this.markLoaded();
        return;
      }
    }

    try {
      await this.useNativeSource(url.href, seq);
      if (this.destroyed || seq !== this.loadSeq) throw new DOMException('Aborted', 'AbortError');
      this.markLoaded();
    } catch (err) {
      if (this.destroyed || seq !== this.loadSeq || isAbortError(err) || this.transcodeAttempted) throw err;
      if (this.prewarmMode) throw err;
      await this.useTranscodedSource(url, seq);
      if (this.destroyed || seq !== this.loadSeq) throw new DOMException('Aborted', 'AbortError');
      this.markLoaded();
    }
  }

  async play(): Promise<void> {
    try {
      await this.video.play();
    } catch (err) {
      if (isAbortError(err)) return;
      if (typeof err === 'object' && err !== null && (err as { name?: string }).name === 'NotAllowedError') return;
      throw err;
    }
  }

  pause(): Promise<void> {
    try {
      this.video.pause();
    } catch {
      /* ignore */
    }
    return Promise.resolve();
  }

  seek(ms: number): Promise<void> {
    const seconds = Math.max(0, ms / 1000);
    const session = this.streamSession;
    if (session) {
      if (session.isTimeBuffered(seconds)) return this.seekVideoTo(seconds);
      return this.restartStreamingAt(seconds);
    }
    return this.seekVideoTo(seconds);
  }

  private seekVideoTo(seconds: number): Promise<void> {
    const video = this.video;
    return new Promise((resolve) => {
      let done = false;
      const abort = new AbortController();
      const finish = () => {
        if (done) return;
        done = true;
        abort.abort();
        window.clearTimeout(timer);
        resolve();
      };
      const timer = window.setTimeout(finish, 400);
      video.addEventListener('seeked', finish, { once: true, signal: abort.signal });
      try {
        video.currentTime = seconds;
      } catch {
        finish();
      }
    });
  }

  async destroy(): Promise<void> {
    if (this.destroyed) return;
    this.destroyed = true;
    this.abort.abort();
    this.loadCancel?.();
    this.loadCancel = null;
    this.workerCancel?.();
    this.workerCancel = null;
    this.disposeStreaming();
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        /* ignore */
      }
      this.worker = null;
    }
    this.onProgress(null);
    this.revokeBlob();
    try {
      this.video.pause();
      this.video.removeAttribute('src');
      this.video.load();
      this.video.remove();
    } catch {
      /* ignore */
    }
    this.listeners.clear();
  }

  private markLoaded(): void {
    this.loaded = true;
    window.setTimeout(() => this.flushFirstFrame(), 0);
  }

  private flushFirstFrame(): void {
    if (!this.loaded || !this.pendingFrame || this.firstFrameEmitted || this.destroyed) return;
    this.firstFrameEmitted = true;
    this.emit('firstVideoRendered');
  }

  private async useNativeSource(source: string, seq: number): Promise<void> {
    this.video.src = source;
    this.video.load();
    await this.waitMetadata();
    if (this.destroyed || seq !== this.loadSeq) throw new DOMException('Aborted', 'AbortError');
  }

  private disposeStreaming(): void {
    const session = this.streamSession;
    this.streamSession = null;
    session?.dispose();
  }

  private async useStreamingTranscodedSource(
    original: URL,
    seq: number,
    startTime = 0,
  ): Promise<boolean> {
    if (this.destroyed || seq !== this.loadSeq) throw new DOMException('Aborted', 'AbortError');
    if (typeof MediaSource === 'undefined') return false;
    this.transcodeAttempted = true;
    this.disposeStreaming();
    const target = dramaTarget(original);
    const input = withDramaAuthToken(rawSourceUrl(original));
    let session!: MseStreamSession;
    session = new MseStreamSession(
      this.video,
      input,
      target,
      ++this.workerJob,
      startTime,
      {
        onProgress: (percent) => {
          if (this.streamSession === session) this.onProgress(percent);
        },
        onFatal: () => {
          if (this.streamSession === session && !this.destroyed) this.emit('error');
        },
        onUpload: (uploadTarget, buffer) => {
          void this.cacheTranscoded(uploadTarget.id, uploadTarget.quality, buffer);
        },
      },
      this.prewarmMode ? 0.5 : 1,
    );
    this.streamSession = session;
    this.onProgress(0);
    const ok = await session.start();
    if (this.destroyed || seq !== this.loadSeq) {
      session.dispose();
      if (this.streamSession === session) this.streamSession = null;
      throw new DOMException('Aborted', 'AbortError');
    }
    if (!ok) {
      session.dispose();
      if (this.streamSession === session) this.streamSession = null;
      return false;
    }
    return true;
  }

  private async restartStreamingAt(seconds: number): Promise<void> {
    const seq = this.loadSeq;
    let url: URL;
    try {
      url = new URL(this.source, window.location.href);
    } catch {
      return this.seekVideoTo(seconds);
    }
    const wasPlaying = !this.video.paused;
    let ok = false;
    try {
      ok = await this.useStreamingTranscodedSource(url, seq, seconds);
    } catch (err) {
      if (isAbortError(err)) return;
      ok = false;
    }
    if (this.destroyed || seq !== this.loadSeq) return;
    if (!ok) {
      if (this.prewarmMode) return;
      try {
        await this.useTranscodedSource(url, seq);
        if (this.destroyed || seq !== this.loadSeq) return;
        this.markLoaded();
        await this.seekVideoTo(seconds);
        if (wasPlaying) void this.video.play().catch(() => undefined);
      } catch {
        /* keep old position */
      }
      return;
    }
    const active = this.streamSession;
    const start = active?.bufferedStart() ?? seconds;
    const target = Math.max(seconds, start);
    await this.seekVideoTo(target);
    if (this.destroyed || seq !== this.loadSeq) return;
    if (wasPlaying) void this.video.play().catch(() => undefined);
  }

  private async useTranscodedSource(original: URL, seq: number): Promise<void> {
    if (this.destroyed || seq !== this.loadSeq) throw new DOMException('Aborted', 'AbortError');
    this.transcodeAttempted = true;
    const target = dramaTarget(original);
    const input = withDramaAuthToken(rawSourceUrl(original));
    this.onProgress(0);
    const buffer = await this.runWorker(input);
    this.onProgress(null);
    if (this.destroyed || seq !== this.loadSeq) throw new DOMException('Aborted', 'AbortError');
    const blob = new Blob([buffer], { type: 'video/mp4' });
    this.revokeBlob();
    this.blobUrl = URL.createObjectURL(blob);
    this.video.src = this.blobUrl;
    this.video.load();
    if (target) void this.cacheTranscoded(target.id, target.quality, buffer);
    await this.waitMetadata();
  }

  private runWorker(input: string): Promise<ArrayBuffer> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(BVC2_WORKER_URL, { type: 'module' });
      this.worker = worker;
      const job = ++this.workerJob;
      let settled = false;
      const cleanup = () => {
        if (this.workerCancel === cancel) this.workerCancel = null;
        this.abort.signal.removeEventListener('abort', onAbort);
        worker.onmessage = null;
        worker.onerror = null;
        worker.onmessageerror = null;
        if (this.worker === worker) this.worker = null;
        try {
          worker.terminate();
        } catch {
          /* ignore */
        }
      };
      const finish = (err: Error | null, buffer?: ArrayBuffer) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err) reject(err);
        else resolve(buffer as ArrayBuffer);
      };
      const onAbort = () => finish(new DOMException('Aborted', 'AbortError'));
      const cancel = () => finish(new DOMException('Aborted', 'AbortError'));
      this.workerCancel = cancel;
      this.abort.signal.addEventListener('abort', onAbort, { once: true });
      worker.onerror = (event) => {
        if (settled) return;
        finish(new Error(event.message || 'bvc2 worker failed'));
      };
      worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
        if (settled || this.destroyed) return;
        const data = event.data;
        if (!data || data.type === 'log' || data.id !== job) return;
        if (data.type === 'progress') {
          this.onProgress(Math.max(0, Math.min(100, Math.round(data.percent))));
          return;
        }
        if (data.type === 'error') {
          finish(new Error(data.message || 'bvc2 transcode failed'));
          return;
        }
        if (data.type === 'done') finish(null, data.buffer);
      };
      const corePlan = resolveCurrentDramaTranscodePlan();
      worker.postMessage({
        type: 'transcode',
        id: job,
        source: input,
        crf: BVC2_CRF,
        preset: BVC2_PRESET,
        cores: corePlan.effectiveCores,
        decodeThreads: corePlan.decode,
        encodeThreads: corePlan.encode,
      });
    });
  }

  private async cacheTranscoded(id: string, quality: string, buffer: ArrayBuffer): Promise<void> {
    try {
      const query = quality ? `?q=${encodeURIComponent(quality)}` : '';
      await fetch(withDramaAuthToken(`/drama-cache/${encodeURIComponent(id)}${query}`), {
        method: 'POST',
        headers: { 'Content-Type': 'video/mp4' },
        body: buffer,
      });
    } catch {
      /* cache is best-effort; blob keeps current playback working */
    }
  }

  private waitMetadata(): Promise<void> {
    const video = this.video;
    if (video.error) return Promise.reject(new Error(`video error ${video.error.code}`));
    if (video.readyState >= 1 && video.videoWidth > 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let done = false;
      const abort = new AbortController();
      const cleanup = () => {
        abort.abort();
        window.clearTimeout(timer);
        if (this.loadCancel === cancel) this.loadCancel = null;
      };
      const finish = (err?: Error) => {
        if (done) return;
        done = true;
        cleanup();
        if (err) reject(err);
        else resolve();
      };
      const cancel = () => finish(new Error('aborted'));
      const timer = window.setTimeout(() => finish(new Error('video metadata timeout')), 30000);
      this.loadCancel = cancel;
      video.addEventListener('loadedmetadata', () => finish(), { once: true, signal: abort.signal });
      video.addEventListener('error', () => finish(new Error(`video error ${video.error?.code || 0}`)), {
        once: true,
        signal: abort.signal,
      });
      if (this.destroyed) cancel();
    });
  }

  private async handleVideoError(): Promise<void> {
    if (this.destroyed || !this.loaded || this.transcodeAttempted) return;
    if (this.prewarmMode) {
      // 后台预热只允许已限核的流式路径；禁止错误兜底绕过限制启动全核整集转码。
      this.emit('error');
      return;
    }
    const seq = this.loadSeq;
    try {
      const url = new URL(this.source, window.location.href);
      await this.useTranscodedSource(url, seq);
      if (this.destroyed || seq !== this.loadSeq) return;
      this.markLoaded();
    } catch {
      // 旧集失败回调不能在新集已开始加载后误报 error。
      if (this.destroyed || seq !== this.loadSeq) return;
      this.emit('error');
    }
  }

  private revokeBlob(): void {
    if (!this.blobUrl) return;
    try {
      URL.revokeObjectURL(this.blobUrl);
    } catch {
      /* ignore */
    }
    this.blobUrl = '';
  }

  private emit(type: string): void {
    const set = this.listeners.get(type);
    if (!set || set.size === 0) return;
    for (const listener of [...set]) {
      try {
        listener();
      } catch {
        /* ignore one listener error */
      }
    }
  }
}

interface DramaPrewarmJob {
  source: string;
  generation: number;
  attempts: number;
  player: NativeVideoPlayer | null;
  loadTask: Promise<void> | null;
  /** 每次尝试只建一个「加载完成 + readyState>=2 首帧数据就绪」watcher，预热与接管共用同一 promise。 */
  readyTask: Promise<void> | null;
  cancelReady: (() => void) | null;
  adopted: boolean;
  ready: boolean;
  failed: boolean;
  retryTimer: number | undefined;
}

export class DramaMediaController implements DramaMediaElement {
  private host: HTMLElement | null = null;
  private stage: HTMLElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private player: NativeVideoPlayer | null = null;
  private players = new Set<NativeVideoPlayer>();
  private revealedPlayers = new WeakSet<NativeVideoPlayer>();
  private playerDirections = new WeakMap<NativeVideoPlayer, DramaSlideDirection>();
  private slideDirection: DramaSlideDirection = 'up';
  private revealFallbackTimer: number | undefined;
  private cleanupTimer: number | undefined;
  private retiredPlayers = new WeakMap<NativeVideoPlayer, Promise<void>>();
  private playerLoads = new WeakMap<NativeVideoPlayer, Promise<void>>();
  private externalVideo: HTMLVideoElement | null = null;
  private externalListeners: Array<[string, EventListener]> = [];
  private source = '';
  private token = 0;
  private loading = false;
  private loaded = false;
  private playing = false;
  private endedValue = false;
  private pendingPlay = false;
  private wantPlaying = false;
  private failed = false;
  private canPlayFired = false;
  private durationValue = 0;
  private currentValue = 0;
  private pendingSeekMs: number | null = null;
  private seekPromise: Promise<void> | null = null;
  private playPromise: Promise<void> | null = null;
  private rateValue = 1;
  private volumeValue = 1;
  private mutedValue = false;
  private videoWidth = 0;
  private videoHeight = 0;
  private ratio: DramaRatio = 'contain';
  private tickTimer: number | undefined;
  private listeners = new Map<string, Set<() => void>>();
  private handlers: DramaMediaHandlers = {};
  private prewarmJob: DramaPrewarmJob | null = null;
  private prewarmGeneration = 0;
  private adoptedPrewarmCancel: (() => void) | null = null;
  readonly style: { objectFit: string };

  constructor() {
    const self = this;
    const prefs = readDramaPlayerPrefs();
    this.rateValue = clampRate(prefs.rate);
    this.volumeValue = clampVolume(prefs.volume);
    this.mutedValue = prefs.muted;
    this.ratio = normalizeRatio(prefs.ratio);
    this.style = {
      get objectFit() {
        return self.ratio;
      },
      set objectFit(value: string) {
        self.setRatio(normalizeRatio(value));
      },
    };
  }

  get currentTime(): number {
    if (this.externalVideo) {
      const t = this.externalVideo.currentTime;
      return Number.isFinite(t) && t >= 0 ? t : this.currentValue;
    }
    if (this.pendingSeekMs != null) return this.pendingSeekMs / 1000;
    if (this.player && this.loaded) {
      try {
        const ms = this.player.currentTime;
        if (Number.isFinite(ms) && ms >= 0) return ms / 1000;
      } catch {
        /* fall back to cached value */
      }
    }
    return this.currentValue;
  }

  set currentTime(seconds: number) {
    this.seek(seconds);
  }

  get duration(): number {
    if (this.externalVideo) {
      const d = this.externalVideo.duration;
      if (Number.isFinite(d) && d > 0) return d;
    }
    return this.durationValue;
  }

  get paused(): boolean {
    if (this.externalVideo) return this.externalVideo.paused;
    return !this.playing;
  }

  get ended(): boolean {
    if (this.externalVideo) return this.externalVideo.ended;
    return this.endedValue;
  }

  get playbackRate(): number {
    return this.rateValue;
  }

  set playbackRate(value: number) {
    const next = clampRate(value);
    const changed = Math.abs(next - this.rateValue) >= 0.0001;
    this.rateValue = next;
    if (this.externalVideo) {
      // 即使缓存值相同也要写回元素：全剧引擎换源/load() 会把元素上的 playbackRate
      // 重置回 defaultPlaybackRate，这里必须把两者都重新对齐。
      try {
        this.externalVideo.defaultPlaybackRate = next;
        this.externalVideo.playbackRate = next;
      } catch {
        /* ignore */
      }
    } else if (changed && this.player && this.loaded) {
      this.player.setPlaybackRate(next);
    }
  }

  get volume(): number {
    return this.volumeValue;
  }

  set volume(value: number) {
    const next = clampVolume(value);
    if (Math.abs(next - this.volumeValue) < 0.0001) return;
    this.volumeValue = next;
    this.applyVolume();
  }

  get muted(): boolean {
    return this.mutedValue;
  }

  set muted(value: boolean) {
    const next = !!value;
    if (next === this.mutedValue) return;
    this.mutedValue = next;
    this.applyVolume();
  }

  get parentElement(): HTMLElement | null {
    return this.host;
  }

  getVideoElement(): HTMLVideoElement | null {
    return this.externalVideo ?? this.player?.video ?? null;
  }

  /**
   * 全剧长片模式接管：停掉分集 NativeVideoPlayer，在同一个 stage 挂一个新的
   * <video> 作为外部托管元素。全剧播放期间由外部（DramaSeriesEngine）管理 src/MSE，
   * 本 controller 只代理 UI 需要的播放控制与事件，避免双播放器抢音/抢事件。
   */
  takeOverExternalVideo(): HTMLVideoElement | null {
    if (typeof document === 'undefined' || !this.stage) return null;
    this.clearPrewarm();
    if (this.externalVideo) this.releaseExternalVideo();
    this.token += 1;
    this.stopTick();
    this.clearTransitionTimers();
    const old = this.player;
    this.player = null;
    if (old) {
      try {
        void old.pause().catch(() => undefined);
      } catch {
        /* ignore */
      }
    }
    this.discardPlayers();
    try {
      this.stage.replaceChildren();
    } catch {
      /* ignore */
    }
    const video = document.createElement('video');
    video.className = 'drama-video drama-video-visible';
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.preload = 'auto';
    video.controls = false;
    video.disablePictureInPicture = false;
    video.style.width = '100%';
    video.style.height = '100%';
    video.style.display = 'block';
    video.style.objectFit = this.ratio;
    this.stage.appendChild(video);
    this.externalVideo = video;
    this.loading = false;
    this.loaded = true;
    this.playing = false;
    this.endedValue = false;
    this.pendingSeekMs = null;
    this.seekPromise = null;
    this.playPromise = null;
    this.failed = false;
    this.canPlayFired = false;
    this.durationValue = 0;
    this.currentValue = 0;
    this.bindExternalVideoEvents(video);
    try {
      video.defaultPlaybackRate = this.rateValue;
      video.playbackRate = this.rateValue;
    } catch {
      /* ignore */
    }
    this.applyVolume();
    this.layout();
    return video;
  }

  private bindExternalVideoEvents(video: HTMLVideoElement): void {
    const add = (type: string, listener: EventListener) => {
      video.addEventListener(type, listener);
      this.externalListeners.push([type, listener]);
    };
    add('play', () => {
      this.playing = true;
      this.endedValue = false;
      this.emit('play');
      this.handlers.onPlay?.();
    });
    add('playing', () => {
      this.playing = true;
      this.emit('playing');
    });
    add('pause', () => {
      this.playing = false;
      this.emit('pause');
      this.handlers.onPause?.();
    });
    add('timeupdate', () => {
      this.currentValue = video.currentTime || 0;
      this.emit('timeupdate');
      this.handlers.onTimeUpdate?.();
    });
    add('durationchange', () => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        this.durationValue = video.duration;
      }
      this.emit('durationchange');
    });
    add('loadedmetadata', () => {
      if (Number.isFinite(video.duration) && video.duration > 0) this.durationValue = video.duration;
      if (video.videoWidth > 0 && video.videoHeight > 0) this.setVideoSize(video.videoWidth, video.videoHeight);
      // load()/换源后按 controller 缓存重新对齐倍速、画面比例与音量，避免全剧 MSE 重载丢设置。
      try {
        video.defaultPlaybackRate = this.rateValue;
        video.playbackRate = this.rateValue;
        video.style.objectFit = this.ratio;
      } catch {
        /* ignore */
      }
      this.applyVolume();
      this.emit('loadedmetadata');
      this.handlers.onLoadedMetadata?.();
    });
    add('resize', () => {
      if (video.videoWidth > 0 && video.videoHeight > 0) this.setVideoSize(video.videoWidth, video.videoHeight);
      this.handlers.onVideoResize?.();
    });
    add('canplay', () => {
      this.canPlayFired = true;
      this.emit('canplay');
      this.handlers.onCanPlay?.();
    });
    add('volumechange', () => {
      const nextMuted = !!video.muted;
      const rawVolume = clampVolume(video.volume);
      // applyVolume() 静音时会把元素 volume 写成 0：不能因此覆盖缓存的非零音量
      const nextVolume = nextMuted && rawVolume === 0 ? this.volumeValue : rawVolume;
      if (nextMuted === this.mutedValue && Math.abs(nextVolume - this.volumeValue) < 0.0001) return;
      this.mutedValue = nextMuted;
      this.volumeValue = nextVolume;
      this.emit('volumechange');
    });
    add('seeking', () => this.emit('seeking'));
    add('seeked', () => {
      this.currentValue = video.currentTime || 0;
      this.emit('seeked');
    });
    add('waiting', () => this.emit('waiting'));
    add('ended', () => {
      this.playing = false;
      this.endedValue = true;
      this.emit('pause');
      this.emit('ended');
      this.emitTimeUpdate();
      this.handlers.onEnded?.();
    });
    add('error', () => {
      this.emit('error');
      this.handlers.onError?.();
    });
  }

  /** 退出全剧模式：解绑并移除外部托管的 video，恢复 controller 对分集播放器的正常控制。 */
  releaseExternalVideo(): void {
    const video = this.externalVideo;
    if (!video) return;
    this.token += 1;
    for (const [type, listener] of this.externalListeners) {
      try {
        video.removeEventListener(type, listener);
      } catch {
        /* ignore */
      }
    }
    this.externalListeners = [];
    try {
      video.pause();
    } catch {
      /* ignore */
    }
    try {
      if (video.parentElement) video.parentElement.removeChild(video);
    } catch {
      /* ignore */
    }
    try {
      video.removeAttribute('src');
      video.load();
    } catch {
      /* ignore */
    }
    this.externalVideo = null;
    this.loading = false;
    this.loaded = false;
    this.playing = false;
    this.endedValue = false;
    this.pendingSeekMs = null;
    this.seekPromise = null;
    this.playPromise = null;
    this.failed = false;
    this.canPlayFired = false;
    this.durationValue = 0;
    this.currentValue = 0;
    if (this.stage) {
      try {
        this.stage.replaceChildren();
      } catch {
        /* ignore */
      }
    }
  }

  attach(host: HTMLElement, stage: HTMLElement) {
    this.host = host;
    this.stage = stage;
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver?.disconnect();
      this.resizeObserver = new ResizeObserver(() => this.layout());
      this.resizeObserver.observe(host);
    }
    this.layout();
  }

  detach() {
    this.unload();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.host = null;
    this.stage = null;
  }

  setHandlers(handlers: DramaMediaHandlers) {
    this.handlers = handlers;
  }

  setSource(source: string) {
    this.source = String(source || '').trim();
  }

  /**
   * 在后台预建下一集的播放资源（HEAD 探测、MSE 首段转码/原生首帧），
   * 切到同一 URL 时直接接管这个播放器，不再重新请求或重新起 worker。
   * 同一目标重复调用会复用现有任务；目标变化会清掉旧任务。
   */
  prewarm(source: string): boolean {
    const target = String(source || '').trim();
    if (!target || target === this.source) return false;
    if (this.prewarmJob) {
      if (this.prewarmJob.source === target) return true;
      this.clearPrewarm();
    }
    const generation = ++this.prewarmGeneration;
    const job: DramaPrewarmJob = {
      source: target,
      generation,
      attempts: 0,
      player: null,
      loadTask: null,
      readyTask: null,
      cancelReady: null,
      adopted: false,
      ready: false,
      failed: false,
      retryTimer: undefined,
    };
    this.prewarmJob = job;
    this.startPrewarmAttempt(job);
    return true;
  }

  clearPrewarm(): void {
    this.prewarmGeneration += 1;
    const job = this.prewarmJob;
    this.prewarmJob = null;
    if (!job) return;
    if (job.retryTimer != null) {
      window.clearTimeout(job.retryTimer);
      job.retryTimer = undefined;
    }
    // 先同步终止旧 watcher（取消路径只停轮询/计时器，绝不 pause/改 muted/改时间）。
    const cancelReady = job.cancelReady;
    job.cancelReady = null;
    cancelReady?.();
    const player = job.player;
    job.player = null;
    job.loadTask = null;
    job.readyTask = null;
    if (player) {
      try {
        void player.destroy().catch(() => undefined);
      } catch {
        /* ignore */
      }
    }
  }

  private cancelAdoptedPrewarm(): void {
    const cancel = this.adoptedPrewarmCancel;
    this.adoptedPrewarmCancel = null;
    cancel?.();
  }

  getPrewarmState(): { source: string; ready: boolean; failed: boolean; attempts: number } | null {
    const job = this.prewarmJob;
    if (!job) return null;
    return { source: job.source, ready: job.ready, failed: job.failed, attempts: job.attempts };
  }

  private startPrewarmAttempt(job: DramaPrewarmJob): void {
    if (this.prewarmJob !== job || job.generation !== this.prewarmGeneration) return;
    if (!job.source || job.source === this.source) return;
    job.attempts += 1;
    job.failed = false;
    job.ready = false;
    job.adopted = false;
    let player: NativeVideoPlayer;
    try {
      player = new NativeVideoPlayer(() => undefined, { prewarm: true });
    } catch (err) {
      this.failPrewarmAttempt(job, null, err);
      return;
    }
    job.player = player;
    const generation = job.generation;
    const isPrewarmOwner = () => (
      this.prewarmJob === job
      && job.generation === this.prewarmGeneration
      && generation === this.prewarmGeneration
      && !job.failed
      && !job.ready
      && !job.adopted
      && job.player === player
    );
    let cancelWatcher: (() => void) | null = null;
    let cancelRequested = false;
    job.cancelReady = () => {
      cancelRequested = true;
      const cancel = cancelWatcher;
      cancelWatcher = null;
      cancel?.();
    };
    player.on('error', () => {
      if (!isPrewarmOwner()) return;
      this.failPrewarmAttempt(job, player, new Error('prewarm playback failed'));
    });
    let task: Promise<void>;
    try {
      task = player.load(job.source);
    } catch (err) {
      this.failPrewarmAttempt(job, player, err);
      return;
    }
    job.loadTask = task;
    const registerCancel = (cancel: () => void) => {
      if (cancelRequested) cancel();
      else cancelWatcher = cancel;
    };
    // 先等待 load()（HEAD/起 worker/拿到 metadata），再用同一个 watcher 等到首帧数据可播
    // （readyState>=2）。预热完成和切集接管都 await 这同一个 readyTask，避免接管时旧 watcher
    // 还在轮询，也避免 native 路径只等 loadedmetadata 就黑帧 markCanPlay。
    const readyTask = task.then(() => {
      job.loadTask = null;
      if (cancelRequested) throw new DOMException('Aborted', 'AbortError');
      if (!job.adopted && !isPrewarmOwner()) throw new DOMException('Aborted', 'AbortError');
      return this.watchPrewarmReady(player, registerCancel);
    });
    job.readyTask = readyTask;
    readyTask.then(() => {
      if (!isPrewarmOwner()) return;
      this.finishPrewarmVideo(player);
      job.ready = true;
      job.failed = false;
      this.handlers.onPrewarmReady?.(job.source);
    }).catch((err) => {
      if (!isPrewarmOwner()) return;
      this.failPrewarmAttempt(job, player, err);
    });
  }

  private finishPrewarmVideo(player: NativeVideoPlayer): void {
    const video = player.video;
    try {
      if (!video.paused) video.pause();
    } catch {
      /* ignore */
    }
    try {
      video.muted = false;
    } catch {
      /* ignore */
    }
    try {
      if (video.currentTime > 0.001) video.currentTime = 0;
    } catch {
      /* ignore */
    }
  }

  private failPrewarmAttempt(job: DramaPrewarmJob, player: NativeVideoPlayer | null, _err: unknown): void {
    if (job.failed || this.prewarmJob !== job) return;
    if (player && job.player !== player) return;
    job.failed = true;
    job.ready = false;
    job.loadTask = null;
    job.readyTask = null;
    const cancelReady = job.cancelReady;
    job.cancelReady = null;
    cancelReady?.();
    if (job.player) {
      const current = job.player;
      job.player = null;
      try {
        void current.destroy().catch(() => undefined);
      } catch {
        /* ignore */
      }
    }
    if (job.generation !== this.prewarmGeneration) return;
    const delay = PREWARM_RETRY_DELAYS_MS[job.attempts - 1];
    if (delay != null) {
      job.retryTimer = window.setTimeout(() => {
        job.retryTimer = undefined;
        if (this.prewarmJob !== job || job.generation !== this.prewarmGeneration) return;
        job.failed = false;
        this.startPrewarmAttempt(job);
      }, delay);
      return;
    }
    const source = job.source;
    this.prewarmJob = null;
    this.prewarmGeneration += 1;
    this.handlers.onPrewarmError?.(source);
  }

  /**
   * 语义：resolve 时只代表 readyState>=2（有可渲染首帧数据）。
   * 成功/失败/取消都不在这里 pause、改 muted 或改 currentTime：
   * 预热拥有者成功后自行收尾；被接管后由接管方统一收尾，旧 watcher 的取消绝不能冻结新播放。
   */
  private watchPrewarmReady(
    player: NativeVideoPlayer,
    registerCancel: (cancel: () => void) => void,
  ): Promise<void> {
    const video = player.video;
    return new Promise((resolve, reject) => {
      let done = false;
      let poll: number | undefined;
      let timeout: number | undefined;
      const cleanup = () => {
        if (poll != null) {
          window.clearInterval(poll);
          poll = undefined;
        }
        if (timeout != null) {
          window.clearTimeout(timeout);
          timeout = undefined;
        }
      };
      const finish = (err?: unknown) => {
        if (done) return;
        done = true;
        cleanup();
        if (err) {
          reject(err instanceof Error ? err : new Error(String(err || 'prewarm failed')));
          return;
        }
        resolve();
      };
      const cancel = () => finish(new DOMException('Aborted', 'AbortError'));
      registerCancel(cancel);
      const check = () => {
        if (done) return;
        if (video.error) {
          finish(new Error(`prewarm video error ${video.error.code}`));
          return;
        }
        if (video.readyState >= 2) {
          finish();
        }
      };
      timeout = window.setTimeout(() => finish(new Error('prewarm ready timeout')), PREWARM_READY_TIMEOUT_MS);
      check();
      if (done) return;
      // 游离 <video> 在暂停态下浏览器可能只预载 metadata；短暂静音自播拿到首帧数据后由收尾方暂停，
      // 接管后停在 0 秒，不产生声音也不推进剧情。
      try {
        video.muted = true;
      } catch {
        /* ignore */
      }
      try {
        void player.play().catch(() => undefined);
      } catch {
        /* ignore */
      }
      poll = window.setInterval(check, 80);
    });
  }

  private takePrewarmForAdoption(): DramaPrewarmJob | null {
    const job = this.prewarmJob;
    if (!job || job.source !== this.source) return null;
    if (!job.ready && !(job.player && !job.failed)) return null;
    job.adopted = true;
    this.prewarmJob = null;
    this.prewarmGeneration += 1;
    if (job.retryTimer != null) {
      window.clearTimeout(job.retryTimer);
      job.retryTimer = undefined;
    }
    return job;
  }

  private adoptPrewarm(token: number, job: DramaPrewarmJob): void {
    const player = job.player;
    if (token !== this.token) {
      job.cancelReady?.();
      job.cancelReady = null;
      return;
    }
    if (!player) {
      job.cancelReady?.();
      job.cancelReady = null;
      this.fail(token, new Error('prewarm player missing'));
      return;
    }
    job.player = null;
    const adoptedCancel = job.cancelReady;
    this.adoptedPrewarmCancel = adoptedCancel;
    this.player = player;
    this.players.add(player);
    this.playerDirections.set(player, this.slideDirection);
    player.promoteFromPrewarm();
    player.clearListeners();
    const video = player.video;
    video.classList.remove(
      'drama-video-enter-up',
      'drama-video-enter-down',
      'drama-video-leave-up',
      'drama-video-leave-down',
    );
    video.classList.add('drama-video-visible');
    const mount = this.stage;
    if (mount) {
      for (const child of Array.from(mount.children)) {
        if (child !== video && child.tagName === 'VIDEO') child.remove();
      }
      if (video.parentElement !== mount) mount.appendChild(video);
    }
    this.bindPlayerEvents(player, token);
    const finish = async () => {
      try {
        if (!job.ready) {
          const readyTask = job.readyTask;
          if (readyTask) await readyTask;
          if (token !== this.token || this.failed || this.player !== player) return;
          // 接管仍在预热的任务时，等同一个 readyTask 到 readyState>=2（首帧数据）才继续；
          // 这里统一恢复音频/回到 0 秒并暂停，随后按 pendingPlay 正常起播。
          try {
            video.muted = false;
          } catch {
            /* ignore */
          }
          try {
            if (video.currentTime > 0.001) video.currentTime = 0;
          } catch {
            /* ignore */
          }
        } else {
          try {
            video.muted = false;
          } catch {
            /* ignore */
          }
        }
        try {
          if (!video.paused) video.pause();
        } catch {
          /* ignore */
        }
        this.loaded = true;
        this.loading = false;
        this.syncDurationFromPlayer();
        this.applyVolume();
        player.setPlaybackRate(this.rateValue);
        this.layout();
        this.emit('durationchange');
        this.emit('loadedmetadata');
        this.handlers.onLoadedMetadata?.();
        if (this.seekPromise) {
          try {
            await this.seekPromise;
          } catch {
            /* keep going */
          }
        }
        if (token !== this.token || this.failed || this.player !== player) return;
        this.syncSizeFromStats();
        this.revealPlayer(token, player);
        this.markCanPlay();
        if (this.pendingPlay && this.wantPlaying) {
          this.pendingPlay = false;
          await this.startPlayback(token);
        }
      } catch (err) {
        if (token === this.token && !this.failed) this.fail(token, err);
      } finally {
        if (this.adoptedPrewarmCancel === adoptedCancel) this.adoptedPrewarmCancel = null;
      }
    };
    void finish();
  }

  setSlideDirection(direction: DramaSlideDirection) {
    this.slideDirection = direction === 'down' ? 'down' : 'up';
  }

  setVideoSize(width: number, height: number) {
    if (!(width > 0 && height > 0)) return;
    if (width === this.videoWidth && height === this.videoHeight) return;
    this.videoWidth = width;
    this.videoHeight = height;
    this.layout();
  }

  setRatio(value: DramaRatio) {
    if (value === this.ratio) return;
    this.ratio = value;
    if (this.externalVideo) this.externalVideo.style.objectFit = value;
    this.layout();
  }

  unload() {
    this.clearPrewarm();
    this.cancelAdoptedPrewarm();
    if (this.externalVideo) this.releaseExternalVideo();
    this.token += 1;
    this.stopTick();
    this.clearTransitionTimers();
    const wasPlaying = this.playing;
    if (wasPlaying) {
      this.playing = false;
      this.emit('pause');
      this.handlers.onPause?.();
    }
    const player = this.player;
    this.player = null;
    void player;
    this.discardPlayers();
    if (this.stage) this.stage.replaceChildren();
    this.loading = false;
    this.loaded = false;
    this.playing = false;
    this.endedValue = false;
    this.pendingPlay = false;
    this.wantPlaying = false;
    this.failed = false;
    this.canPlayFired = false;
    this.durationValue = 0;
    this.currentValue = 0;
    this.pendingSeekMs = null;
    this.seekPromise = null;
    this.playPromise = null;
    this.handlers.onTranscodeProgress?.(null);
  }

  load(): void {
    if (this.externalVideo) return;
    this.cancelAdoptedPrewarm();
    const token = ++this.token;
    this.stopTick();
    this.clearTransitionTimers();
    // 画中画里播放时不能新建/销毁 video，否则 PiP 窗口会卡在旧元素的最后一帧；
    // 复用当前 PiP 的 video 元素原地换源，下一集才能继续在画中画里播放。
    const pipPlayer = this.pictureInPicturePlayer();
    const wasPlaying = this.playing;
    if (wasPlaying) {
      this.playing = false;
      this.emit('pause');
      this.handlers.onPause?.();
    }
    const old = this.player;
    // 切到的源正好有浏览器侧预热好的播放器时直接接管：不重复 HEAD/起 worker。
    const prewarm = pipPlayer ? null : this.takePrewarmForAdoption();
    if (pipPlayer || (!prewarm && this.prewarmJob)) this.clearPrewarm();
    const reusable = pipPlayer || this.reusablePlayer(old);
    this.player = null;
    if (old) void old.pause().catch(() => undefined);
    this.loading = true;
    this.loaded = false;
    this.playing = false;
    this.endedValue = false;
    this.pendingPlay = false;
    this.wantPlaying = false;
    this.failed = false;
    this.canPlayFired = false;
    this.durationValue = 0;
    this.currentValue = 0;
    this.pendingSeekMs = null;
    this.seekPromise = null;
    this.playPromise = null;
    this.handlers.onTranscodeProgress?.(null);
    if (prewarm) {
      this.discardPlayers();
      if (this.stage) this.stage.replaceChildren();
      this.adoptPrewarm(token, prewarm);
      return;
    }
    if (reusable) {
      // 普通切集/换档与系统原生 PiP 一样原地复用同一个 <video>：
      // 不再每次新建元素、滑屏 380ms 和延迟销毁旧节点。
      void this.reloadInPlace(token, reusable);
      return;
    }
    void this.openSource(token, this.source);
  }

  private reusablePlayer(player: NativeVideoPlayer | null): NativeVideoPlayer | null {
    if (!player || !this.stage || !this.players.has(player)) return null;
    if (player.video.parentElement !== this.stage) return null;
    return player;
  }

  private pictureInPicturePlayer(): NativeVideoPlayer | null {
    if (typeof document === 'undefined') return null;
    const pip = (document as Document & { pictureInPictureElement?: Element | null }).pictureInPictureElement;
    if (pip) {
      if (this.player?.video === pip) return this.player;
      for (const player of this.players) {
        if (player.video === pip) return player;
      }
    }
    return null;
  }

  private async reloadInPlace(token: number, player: NativeVideoPlayer) {
    if (token !== this.token) return;
    if (!this.source) {
      this.loading = false;
      return;
    }
    try {
      this.player = player;
      this.players.add(player);
      this.revealedPlayers.add(player);
      this.playerDirections.set(player, this.slideDirection);
      // 复用路径不需要滑屏过渡，直接把其他残留节点同步退场，保留当前 video 可见。
      this.cleanupOldPlayers(player);
      const video = player.video;
      video.classList.remove(
        'drama-video-enter-up',
        'drama-video-enter-down',
        'drama-video-leave-up',
        'drama-video-leave-down',
      );
      video.classList.add('drama-video-visible');
      player.clearListeners();
      this.bindPlayerEvents(player, token);
      const loadTask = player.load(this.source);
      this.playerLoads.set(player, loadTask.then(() => undefined, () => undefined));
      await loadTask;
      if (token !== this.token || this.failed) {
        if (token === this.token && this.player === player) this.player = null;
        if (token === this.token) this.retirePlayer(player);
        return;
      }
      this.loaded = true;
      this.loading = false;
      this.syncDurationFromPlayer();
      this.applyVolume();
      // 原地复用也要恢复倍速/音量/静音与现有画面比例（controller.ratio 由 layout 沿用）。
      player.setPlaybackRate(this.rateValue);
      this.layout();
      this.emit('durationchange');
      this.emit('loadedmetadata');
      this.handlers.onLoadedMetadata?.();
      if (this.seekPromise) {
        try {
          await this.seekPromise;
        } catch {
          /* keep going */
        }
      }
      if (token !== this.token) return;
      if (this.pendingPlay && this.wantPlaying) {
        this.pendingPlay = false;
        await this.startPlayback(token);
      }
    } catch (err) {
      if (token === this.token) this.fail(token, err);
    }
  }

  async play(): Promise<void> {
    if (this.externalVideo) {
      this.wantPlaying = true;
      try {
        await this.externalVideo.play();
      } catch {
        /* autoplay blocked */
      }
      return;
    }
    if (!this.source) return;
    this.wantPlaying = true;
    if (this.loading || !this.loaded || !this.player) {
      this.pendingPlay = true;
      return;
    }
    await this.startPlayback(this.token);
  }

  pause(): void {
    this.pendingPlay = false;
    this.wantPlaying = false;
    if (this.externalVideo) {
      try {
        this.externalVideo.pause();
      } catch {
        /* ignore */
      }
      return;
    }
    const player = this.player;
    if (!player || !this.loaded) return;
    let status = 0;
    try {
      status = player.getStatus();
    } catch {
      return;
    }
    if (status === 6 || status === 9) {
      void player.pause().catch(() => undefined);
    }
  }

  addEventListener(type: string, listener: () => void): void {
    if (typeof listener !== 'function') return;
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  closest(selector: string): Element | null {
    return this.host?.closest(selector) ?? null;
  }

  private emit(type: string) {
    const set = this.listeners.get(type);
    if (!set || set.size === 0) return;
    for (const listener of [...set]) {
      try {
        listener();
      } catch {
        /* ignore one listener error */
      }
    }
  }

  private async openSource(token: number, source: string) {
    if (token !== this.token) return;
    if (!source || !this.host || !this.stage) {
      this.loading = false;
      return;
    }
    const mount = this.stage;
    try {
      let player: NativeVideoPlayer;
      player = new NativeVideoPlayer((percent) => {
        if (this.player === player) this.handlers.onTranscodeProgress?.(percent);
      });
      const direction = this.slideDirection;
      this.playerDirections.set(player, direction);
      player.video.classList.add(direction === 'down' ? 'drama-video-enter-down' : 'drama-video-enter-up');
      this.players.add(player);
      mount.appendChild(player.video);
      if (token !== this.token) {
        this.retirePlayer(player);
        return;
      }
      this.player = player;
      this.bindPlayerEvents(player, token);
      const loadTask = player.load(source);
      this.playerLoads.set(player, loadTask.then(() => undefined, () => undefined));
      await loadTask;
      if (token !== this.token || this.failed) {
        if (this.player === player) this.player = null;
        this.retirePlayer(player);
        return;
      }
      this.loaded = true;
      this.loading = false;
      this.syncDurationFromPlayer();
      this.applyVolume();
      player.setPlaybackRate(this.rateValue);
      this.layout();
      this.emit('durationchange');
      this.emit('loadedmetadata');
      this.handlers.onLoadedMetadata?.();
      if (this.seekPromise) {
        try {
          await this.seekPromise;
        } catch {
          /* keep going */
        }
      }
      if (token !== this.token) return;
      if (this.pendingPlay && this.wantPlaying) {
        this.pendingPlay = false;
        await this.startPlayback(token);
      }
      if (token === this.token && this.player === player) this.scheduleReveal(token, player);
    } catch (err) {
      this.fail(token, err);
    }
  }

  private scheduleReveal(token: number, player: NativeVideoPlayer) {
    window.clearTimeout(this.revealFallbackTimer);
    if (token !== this.token || this.player !== player) return;
    if (player.hasRenderableFrame()) {
      this.revealPlayer(token, player);
      return;
    }
    this.revealFallbackTimer = window.setTimeout(() => {
      if (token !== this.token || this.player !== player) return;
      this.revealPlayer(token, player);
    }, 280);
  }

  private revealPlayer(token: number, player: NativeVideoPlayer) {
    if (token !== this.token || this.player !== player || this.revealedPlayers.has(player)) return;
    this.revealedPlayers.add(player);
    const video = player.video;
    const direction = this.playerDirections.get(player) || this.slideDirection;
    for (const other of this.players) {
      if (other === player) continue;
      if (!this.revealedPlayers.has(other)) continue;
      other.video.classList.remove('drama-video-leave-up', 'drama-video-leave-down');
      other.video.classList.add(direction === 'down' ? 'drama-video-leave-down' : 'drama-video-leave-up');
    }
    void video.offsetWidth;
    video.classList.remove('drama-video-enter-up', 'drama-video-enter-down');
    video.classList.add('drama-video-visible');
    window.clearTimeout(this.cleanupTimer);
    this.cleanupTimer = window.setTimeout(() => {
      if (token !== this.token || this.player !== player) return;
      this.cleanupOldPlayers(player);
    }, 380);
  }

  private cleanupOldPlayers(keep: NativeVideoPlayer) {
    for (const player of [...this.players]) {
      if (player === keep) continue;
      this.retirePlayer(player);
    }
    const container = this.stage;
    if (!container) return;
    for (const child of Array.from(container.children)) {
      if (child !== keep.video && child.tagName === 'VIDEO') child.remove();
    }
  }

  private retirePlayer(player: NativeVideoPlayer | null) {
    if (!player) return;
    this.players.delete(player);
    player.video.remove();
    void this.retire(player);
  }

  private discardPlayers() {
    for (const player of [...this.players]) {
      this.players.delete(player);
      void this.retire(player);
    }
  }

  private clearTransitionTimers() {
    if (this.revealFallbackTimer != null) {
      window.clearTimeout(this.revealFallbackTimer);
      this.revealFallbackTimer = undefined;
    }
    if (this.cleanupTimer != null) {
      window.clearTimeout(this.cleanupTimer);
      this.cleanupTimer = undefined;
    }
  }

  private bindPlayerEvents(player: NativeVideoPlayer, token: number) {
    const current = () => token === this.token && this.player === player && !this.failed;
    player.on('playing', () => {
      if (current()) this.handlePlaying();
    });
    player.on('played', () => {
      if (current()) this.handlePlaying();
    });
    player.on('paused', () => {
      if (current()) this.handlePaused();
    });
    player.on('ended', () => {
      if (current()) this.handleEnded();
    });
    player.on('seeking', () => {
      if (current()) this.emit('seeking');
    });
    player.on('seeked', () => {
      if (!current()) return;
      if (this.pendingSeekMs == null) this.syncCurrentFromPlayer();
      this.emit('seeked');
      this.emitTimeUpdate();
    });
    player.on('firstVideoRendered', () => {
      if (!current()) return;
      this.syncSizeFromStats();
      this.revealPlayer(token, player);
      this.markCanPlay();
    });
    player.on('volumeChange', () => {
      if (current()) this.emit('volumechange');
    });
    player.on('error', () => {
      if (current()) this.fail(token, new Error('playback failed'));
    });
  }

  private handlePlaying() {
    if (!this.wantPlaying) {
      void this.player?.pause().catch(() => undefined);
      return;
    }
    this.syncCurrentFromPlayer();
    this.syncSizeFromStats();
    if (!this.playing) {
      this.playing = true;
      this.endedValue = false;
      this.emit('play');
      this.handlers.onPlay?.();
      this.startTick();
    }
  }

  private handlePaused() {
    if (!this.playing || this.wantPlaying) return;
    this.playing = false;
    this.stopTick();
    this.emit('pause');
    this.handlers.onPause?.();
  }

  private handleEnded() {
    const wasPlaying = this.playing;
    this.playing = false;
    this.endedValue = true;
    this.wantPlaying = false;
    this.pendingPlay = false;
    this.syncCurrentFromPlayer();
    this.stopTick();
    if (wasPlaying) {
      this.emit('pause');
      this.handlers.onPause?.();
    }
    this.emitTimeUpdate();
    this.emit('ended');
    this.handlers.onEnded?.();
  }

  private markCanPlay() {
    if (this.canPlayFired) return;
    this.canPlayFired = true;
    this.emit('canplay');
    this.handlers.onCanPlay?.();
  }

  private startPlayback(token: number): Promise<void> {
    if (token !== this.token) return Promise.resolve();
    const player = this.player;
    if (!player) return Promise.resolve();
    if (this.playPromise) return this.playPromise;
    let task: Promise<void> | null = null;
    const run = async () => {
      try {
        if (this.seekPromise) await this.seekPromise.catch(() => undefined);
        if (token !== this.token || !this.wantPlaying) {
          if (token === this.token) void player.pause().catch(() => undefined);
          return;
        }
        try {
          if (player.getStatus() === 7) this.endedValue = false;
        } catch {
          /* ignore */
        }
        await player.play();
        if (token === this.token && !this.wantPlaying) {
          try {
            if (player.getStatus() === 6) await player.pause();
          } catch {
            /* ignore */
          }
        }
      } catch (err) {
        if (token === this.token && this.wantPlaying) this.fail(token, err);
      } finally {
        if (this.playPromise === task) this.playPromise = null;
      }
    };
    task = run();
    this.playPromise = task;
    return task;
  }

  private seek(seconds: number) {
    if (!Number.isFinite(seconds)) return;
    if (this.externalVideo) {
      const video = this.externalVideo;
      const max = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Number.MAX_SAFE_INTEGER;
      const next = Math.min(max, Math.max(0, seconds));
      this.currentValue = next;
      try {
        video.currentTime = next;
      } catch {
        /* ignore */
      }
      return;
    }
    const max = this.durationValue > 0 ? this.durationValue : Number.MAX_SAFE_INTEGER;
    const next = Math.min(max, Math.max(0, seconds));
    const targetMs = Math.max(0, Math.round(next * 1000));
    this.currentValue = next;
    this.pendingSeekMs = targetMs;
    if (!this.player || !this.loaded) return;
    const player = this.player;
    try {
      const request = player.seek(targetMs).then(() => {
        if (this.pendingSeekMs === targetMs) this.pendingSeekMs = null;
        this.syncCurrentFromPlayer();
      }).catch(() => {
        if (this.pendingSeekMs === targetMs) this.pendingSeekMs = null;
      });
      this.seekPromise = request;
    } catch {
      this.pendingSeekMs = null;
    }
  }

  private syncCurrentFromPlayer() {
    if (!this.player || !this.loaded || this.pendingSeekMs != null) return;
    try {
      const ms = this.player.currentTime;
      if (Number.isFinite(ms) && ms >= 0) this.currentValue = ms / 1000;
    } catch {
      /* keep cached value */
    }
  }

  private syncSizeFromStats() {
    if (!this.player) return;
    try {
      const stats = this.player.getStats();
      if (stats.width > 0 && stats.height > 0) this.setVideoSize(stats.width, stats.height);
    } catch {
      /* ignore */
    }
  }

  private syncDurationFromPlayer() {
    if (!this.player) return;
    try {
      const durationMs = this.player.getDuration();
      if (durationMs <= 0) return;
      const next = durationMs / 1000;
      if (Math.abs(next - this.durationValue) < 0.01) return;
      this.durationValue = next;
      this.emit('durationchange');
    } catch {
      /* ignore */
    }
  }

  private startTick() {
    if (this.tickTimer != null || typeof window === 'undefined') return;
    this.tickTimer = window.setInterval(() => {
      if (!this.playing) return;
      this.syncCurrentFromPlayer();
      this.syncSizeFromStats();
      this.syncDurationFromPlayer();
      if (this.videoWidth > 0) this.markCanPlay();
      this.emitTimeUpdate();
    }, 100);
  }

  private stopTick() {
    if (this.tickTimer == null || typeof window === 'undefined') return;
    window.clearInterval(this.tickTimer);
    this.tickTimer = undefined;
  }

  private emitTimeUpdate() {
    this.emit('timeupdate');
    this.handlers.onTimeUpdate?.();
  }

  private applyVolume() {
    if (this.externalVideo) {
      try {
        this.externalVideo.muted = this.mutedValue;
        this.externalVideo.volume = this.mutedValue ? 0 : this.volumeValue;
      } catch {
        /* ignore */
      }
      return;
    }
    if (!this.player || !this.loaded) return;
    try {
      this.player.setVolume(this.mutedValue ? 0 : this.volumeValue);
    } catch {
      /* ignore */
    }
  }

  private fail(token: number, err: unknown) {
    if (token !== this.token || this.failed) return;
    this.failed = true;
    this.clearPrewarm();
    this.cancelAdoptedPrewarm();
    const wasPlaying = this.playing;
    const player = this.player;
    this.player = null;
    void player;
    this.clearTransitionTimers();
    this.discardPlayers();
    if (this.stage) this.stage.replaceChildren();
    this.loading = false;
    this.loaded = false;
    this.playing = false;
    this.endedValue = false;
    this.pendingPlay = false;
    this.wantPlaying = false;
    this.stopTick();
    this.handlers.onTranscodeProgress?.(null);
    if (wasPlaying) {
      this.emit('pause');
      this.handlers.onPause?.();
    }
    this.emit('error');
    this.handlers.onError?.();
    void err;
  }

  private retire(player: NativeVideoPlayer | null): Promise<void> {
    if (!player) return Promise.resolve();
    const existing = this.retiredPlayers.get(player);
    if (existing) return existing;
    const loadTask = this.playerLoads.get(player);
    const task = Promise.resolve()
      .then(async () => {
        await loadTask;
        await player.destroy();
      })
      .catch(() => undefined);
    this.retiredPlayers.set(player, task);
    return task;
  }

  private layout() {
    const host = this.host;
    const stage = this.stage;
    if (!host || !stage) return;
    const hostWidth = host.clientWidth;
    const hostHeight = host.clientHeight;
    if (hostWidth <= 0 || hostHeight <= 0) return;
    let stageWidth = hostWidth;
    let stageHeight = hostHeight;
    let scaleX = 1;
    let scaleY = 1;
    if (this.videoWidth > 0 && this.videoHeight > 0) {
      const fit = Math.min(hostWidth / this.videoWidth, hostHeight / this.videoHeight);
      const cover = Math.max(hostWidth / this.videoWidth, hostHeight / this.videoHeight);
      if (this.ratio === 'contain') {
        stageWidth = this.videoWidth * fit;
        stageHeight = this.videoHeight * fit;
      } else {
        stageWidth = this.videoWidth * cover;
        stageHeight = this.videoHeight * cover;
        if (this.ratio === 'fill') {
          scaleX = hostWidth / stageWidth;
          scaleY = hostHeight / stageHeight;
        }
      }
    }
    stageWidth = Math.max(1, stageWidth);
    stageHeight = Math.max(1, stageHeight);
    stage.style.width = `${stageWidth}px`;
    stage.style.height = `${stageHeight}px`;
    stage.style.transform = `translate(-50%, -50%) scale(${scaleX}, ${scaleY})`;
    if (this.player && this.loaded) {
      try {
        this.player.resize(stageWidth, stageHeight);
      } catch {
        /* ignore */
      }
    }
  }
}
