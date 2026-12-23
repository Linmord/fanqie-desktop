import { readDramaPlayerPrefs, type DramaRatio } from './playbackPrefs';
import { needsDramaH264Transcode } from './dramaTranscode';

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
  onCanPlay?: () => void;
  onPlay?: () => void;
  onPause?: () => void;
  onEnded?: () => void;
  onTimeUpdate?: () => void;
  onError?: () => void;
  onTranscodeProgress?: (percent: number | null) => void;
}

/** 外层可以把自己的 <video> 元素借给浮窗：传 host 后 DramaInPagePip 直接 appendChild 同一元素续播。 */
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
  setVideoPresentationHost?(host: HTMLElement | null): void;
  moveToHost?(host: HTMLElement | null): void;
  /** 页内浮窗专用：按快照在新 host 里重建一个独立播放器（不与主 player 共用元素，避免双画面）。 */
  createPipPlayer?(source: string, host: HTMLElement): DramaPipPlayer | null;
}

type DramaSlideDirection = 'up' | 'down';

const BVC2_WORKER_URL = '/workers/bvc2-worker.js';
const BVC2_CRF = 31;
const BVC2_PRESET = 0;

type WorkerMessage =
  | { type: 'progress'; id: number; percent: number; seconds: number; duration: number }
  | { type: 'done'; id: number; buffer: ArrayBuffer }
  | { type: 'error'; id: number; message?: string };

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
  private blobUrl = '';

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
    if (typeof window !== 'undefined' && 'documentPictureInPicture' in window) {
      video.disablePictureInPicture = true;
    }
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
    try { if (this.blobUrl) URL.revokeObjectURL(this.blobUrl); } catch { /* ignore */ }
    this.blobUrl = '';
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

class NativeVideoPlayer {
  readonly video: HTMLVideoElement;
  private readonly onProgress: (percent: number | null) => void;
  private readonly abort = new AbortController();
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  private worker: Worker | null = null;
  private workerCancel: (() => void) | null = null;
  private workerJob = 0;
  private loadSeq = 0;
  private blobUrl = '';
  private source = '';
  private loaded = false;
  private destroyed = false;
  private firstFrameEmitted = false;
  private pendingFrame = false;
  private loadCancel: (() => void) | null = null;
  private transcodeAttempted = false;

  constructor(onProgress: (percent: number | null) => void) {
    this.onProgress = onProgress;
    const video = document.createElement('video');
    video.className = 'drama-video';
    video.playsInline = true;
    video.preload = 'auto';
    video.controls = false;
    // 支持文档画中画时禁用原生视频 PiP，统一走带弹幕层的画中画窗口
    if (typeof window !== 'undefined' && 'documentPictureInPicture' in window) {
      video.disablePictureInPicture = true;
    }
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
    return Number.isFinite(value) && value > 0 ? value * 1000 : 0;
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
      this.video.playbackRate = clampRate(rate);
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

  async load(source: string): Promise<void> {
    const seq = ++this.loadSeq;
    this.workerCancel?.();
    this.workerCancel = null;
    try {
      this.worker?.terminate();
    } catch {
      /* ignore */
    }
    this.worker = null;
    this.source = source;
    this.loaded = false;
    this.firstFrameEmitted = false;
    this.pendingFrame = false;
    this.transcodeAttempted = false;
    this.revokeBlob();
    this.onProgress(null);

    const url = new URL(source, window.location.href);
    if (isDramaStream(url)) {
      const response = await fetch(url.href, {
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
        await this.useTranscodedSource(url, seq);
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
    const video = this.video;
    const seconds = Math.max(0, ms / 1000);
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

  private async useTranscodedSource(original: URL, seq: number): Promise<void> {
    if (this.destroyed || seq !== this.loadSeq) throw new DOMException('Aborted', 'AbortError');
    this.transcodeAttempted = true;
    const target = dramaTarget(original);
    const input = rawSourceUrl(original);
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
      worker.onerror = (event) => finish(new Error(event.message || 'bvc2 worker failed'));
      worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
        const data = event.data;
        if (!data || data.id !== job) return;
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
      worker.postMessage({
        type: 'transcode',
        id: job,
        source: input,
        crf: BVC2_CRF,
        preset: BVC2_PRESET,
      });
    });
  }

  private async cacheTranscoded(id: string, quality: string, buffer: ArrayBuffer): Promise<void> {
    try {
      const query = quality ? `?q=${encodeURIComponent(quality)}` : '';
      await fetch(`/drama-cache/${encodeURIComponent(id)}${query}`, {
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
    try {
      const url = new URL(this.source, window.location.href);
      await this.useTranscodedSource(url, this.loadSeq);
      this.markLoaded();
    } catch {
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

export class DramaMediaController implements DramaMediaElement {
  private host: HTMLElement | null = null;
  private stage: HTMLElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private player: NativeVideoPlayer | null = null;
  private players = new Set<NativeVideoPlayer>();
  private revealedPlayers = new WeakSet<NativeVideoPlayer>();
  private playerDirections = new WeakMap<NativeVideoPlayer, DramaSlideDirection>();
  private externalHost: HTMLElement | null = null;
  private slideDirection: DramaSlideDirection = 'up';
  private revealFallbackTimer: number | undefined;
  private cleanupTimer: number | undefined;
  private retiredPlayers = new WeakMap<NativeVideoPlayer, Promise<void>>();
  private playerLoads = new WeakMap<NativeVideoPlayer, Promise<void>>();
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
  readonly style: { objectFit: string };

  constructor() {
    const self = this;
    const prefs = readDramaPlayerPrefs();
    this.rateValue = clampRate(prefs.rate);
    this.volumeValue = clampVolume(prefs.volume);
    this.mutedValue = prefs.muted;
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
    return this.durationValue;
  }

  get paused(): boolean {
    return !this.playing;
  }

  get ended(): boolean {
    return this.endedValue;
  }

  get playbackRate(): number {
    return this.rateValue;
  }

  set playbackRate(value: number) {
    const next = clampRate(value);
    if (Math.abs(next - this.rateValue) < 0.0001) return;
    this.rateValue = next;
    if (this.player && this.loaded) this.player.setPlaybackRate(next);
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
    return this.player?.video ?? null;
  }

  /** 把当前 video 挂到画中画窗口（host）或还原回播放器舞台（null）。
   * DOM PiP 已改由 DramaControls 自己维护展示宿主，这里保留给兼容：只切换 controls 与布局。 */
  setVideoPresentationHost(host: HTMLElement | null): void {
    this.externalHost = host;
    const target = host || this.stage;
    const video = this.player?.video ?? null;
    if (!target || !video) {
      if (!host) this.layout();
      return;
    }
    const wasPlaying = !video.paused;
    if (video.parentElement !== target) target.appendChild(video);
    video.controls = !!host;
    if (host && wasPlaying && video.paused) void video.play().catch(() => undefined);
    if (!host) this.layout();
  }

  /** 页内浮窗 / DOM PiP 直接复用同一 <video> 元素。 */
  moveToHost(host: HTMLElement | null): void {
    this.setVideoPresentationHost(host);
  }

  /** 页内浮窗独立播放器：新建一个 NativeVideoPlayer 挂到浮窗 host，元素不与主播放器共用。 */
  createPipPlayer(source: string, host: HTMLElement): DramaPipPlayer | null {
    if (!host) return null;
    // 用一个轻量包装：把 loadSource 的结果接到 DramaPipPlayer 接口上
    const impl = new DramaPipPlayerImpl(() => undefined);
    const video = impl.getVideoElement();
    host.appendChild(video);
    void impl.loadSource(source).catch(() => undefined);
    return impl;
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
    this.externalHost = null;
    this.host = null;
    this.stage = null;
  }

  setHandlers(handlers: DramaMediaHandlers) {
    this.handlers = handlers;
  }

  setSource(source: string) {
    this.source = String(source || '').trim();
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
    this.layout();
  }

  unload() {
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
    if (pipPlayer) {
      void this.reloadInPlace(token, pipPlayer);
      return;
    }
    void this.openSource(token, this.source);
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
    // 文档画中画窗口打开时（video 被挂到 PiP 文档），同样必须复用当前 video 续播
    const docPip = (window as unknown as { documentPictureInPicture?: { window?: Window | null } }).documentPictureInPicture;
    if (docPip?.window) {
      if (this.player) return this.player;
      for (const player of this.players) {
        if (player.video.ownerDocument === docPip.window.document) return player;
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
      player.clearListeners();
      this.player = player;
      this.players.add(player);
      this.revealedPlayers.add(player);
      this.playerDirections.set(player, this.slideDirection);
      const video = player.video;
      video.classList.remove(
        'drama-video-enter-up',
        'drama-video-enter-down',
        'drama-video-leave-up',
        'drama-video-leave-down',
      );
      video.classList.add('drama-video-visible');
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
      if (this.rateValue !== 1) player.setPlaybackRate(this.rateValue);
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
    const mount = this.externalHost || this.stage;
    try {
      let player: NativeVideoPlayer;
      player = new NativeVideoPlayer((percent) => {
        if (this.player === player) this.handlers.onTranscodeProgress?.(percent);
      });
      const direction = this.slideDirection;
      this.playerDirections.set(player, direction);
      player.video.classList.add(direction === 'down' ? 'drama-video-enter-down' : 'drama-video-enter-up');
      this.players.add(player);
      if (this.externalHost) player.video.controls = true;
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
      if (this.rateValue !== 1) player.setPlaybackRate(this.rateValue);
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
    const container = this.externalHost || this.stage;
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
