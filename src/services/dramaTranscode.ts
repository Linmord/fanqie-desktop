import {
  dramaNeedsH264ForCodec,
  dramaStreamUrl,
  nativeHevcPlaybackSupported,
  withDramaAuthToken,
} from './dramaQuality.ts';
import {
  formatTranscodeOomError,
  isTranscodeOutOfMemoryError,
  resolveOomFallbackCores,
  resolveTranscodeJobPlan,
  transcodeThreadPlan,
  type TranscodeCorePreference,
  type TranscodeJobPlan,
} from './transcodeCores.ts';

export { nativeHevcPlaybackSupported } from './dramaQuality.ts';

const BVC2_WORKER_URL = '/workers/bvc2-worker.js';
const BVC2_CRF = 31;
const BVC2_PRESET = 0;

type Bvc2WorkerMessage =
  | { type: 'log'; message?: string }
  | { type: 'progress'; id: number; percent: number; seconds: number; duration: number }
  | { type: 'done'; id: number; buffer: ArrayBuffer }
  | { type: 'error'; id: number; message?: string };

export interface Bvc2TranscodeOptions {
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
  /** 用户设置档位；不传时按自动档（仅用于兼容旧调用方/测试）。 */
  corePreference?: TranscodeCorePreference;
}

export interface OfflineH264Result {
  transcoded: boolean;
  codec: string;
}

let nextJobId = 0;

export function needsDramaH264Transcode(codec: string | undefined): boolean {
  return dramaNeedsH264ForCodec(codec, nativeHevcPlaybackSupported());
}

function qualityQuery(quality: string): string {
  const trimmed = String(quality || '').trim();
  return trimmed ? `?q=${encodeURIComponent(trimmed)}` : '';
}

export function dramaPlaybackUrl(
  videoId: string,
  quality: string,
  nativeHevc: boolean = nativeHevcPlaybackSupported(),
): string {
  // 与播放器实际 GET 的 /drama-stream 地址保持完全一致的 query（含 hevc），
  // 否则 HEAD 探测的编码选档可能和随后拉的流不一致。
  return dramaStreamUrl(videoId, quality, true, nativeHevc);
}

export function dramaSourceUrl(videoId: string, quality: string): string {
  return `/drama-source/${encodeURIComponent(videoId)}${qualityQuery(quality)}`;
}

export function dramaCacheUploadUrl(videoId: string, quality: string): string {
  return `/drama-cache/${encodeURIComponent(videoId)}${qualityQuery(quality)}`;
}

function abortError(): DOMException {
  return new DOMException('Aborted', 'AbortError');
}

export function isAbortError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { name?: string }).name === 'AbortError';
}

/** 探测 /drama-stream 当前实际会下发的编码：已有 H.264 缓存的集会返回 h264。 */
export async function probeDramaPlaybackCodec(
  videoId: string,
  quality: string,
  signal?: AbortSignal,
): Promise<string> {
  const response = await fetch(withDramaAuthToken(dramaPlaybackUrl(videoId, quality)), {
    method: 'HEAD',
    cache: 'no-store',
    signal,
  });
  if (!response.ok) {
    throw new Error(`检查离线片源失败 (${response.status})`);
  }
  return (response.headers.get('X-Drama-Codec') || '').trim().toLowerCase();
}

function resolveTranscodePlan(corePreference?: TranscodeCorePreference): TranscodeJobPlan {
  if (typeof navigator === 'undefined') return resolveTranscodeJobPlan(corePreference ?? 'auto');
  const nav = navigator as Navigator & { deviceMemory?: number };
  return resolveTranscodeJobPlan(corePreference ?? 'auto', nav.hardwareConcurrency, nav.deviceMemory);
}

export function runBvc2Transcode(
  source: string,
  options: Bvc2TranscodeOptions = {},
): Promise<ArrayBuffer> {
  const plan = resolveTranscodePlan(options.corePreference);
  return runBvc2TranscodeWithPlan(source, plan.effectiveCores, plan.decode, plan.encode, options);
}

function runBvc2TranscodeWithPlan(
  source: string,
  cores: number,
  decodeThreads: number,
  encodeThreads: number,
  options: Bvc2TranscodeOptions = {},
): Promise<ArrayBuffer> {
  const { signal, onProgress } = options;
  return new Promise<ArrayBuffer>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    let worker: Worker;
    try {
      worker = new Worker(BVC2_WORKER_URL, { type: 'module' });
    } catch (error) {
      reject(error instanceof Error ? error : new Error('无法启动转码线程'));
      return;
    }
    const job = ++nextJobId;
    let settled = false;
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      try {
        worker.terminate();
      } catch {
        /* ignore */
      }
    };
    const finish = (error: Error | null, buffer?: ArrayBuffer) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve(buffer as ArrayBuffer);
    };
    const onAbort = () => finish(abortError());
    signal?.addEventListener('abort', onAbort, { once: true });
    worker.onerror = (event) => finish(new Error(event.message || 'bvc2 worker failed'));
    worker.onmessageerror = () => finish(new Error('bvc2 worker message error'));
    worker.onmessage = (event: MessageEvent<Bvc2WorkerMessage>) => {
      const data = event.data;
      if (!data || data.type === 'log' || data.id !== job) return;
      if (data.type === 'progress') {
        onProgress?.(Math.max(0, Math.min(100, Math.round(data.percent))));
        return;
      }
      if (data.type === 'error') {
        finish(new Error(data.message || 'bvc2 transcode failed'));
        return;
      }
      finish(null, data.buffer);
    };
    try {
      worker.postMessage({
        type: 'transcode',
        id: job,
        source,
        crf: BVC2_CRF,
        preset: BVC2_PRESET,
        cores,
        decodeThreads,
        encodeThreads,
      });
    } catch (error) {
      finish(error instanceof Error ? error : new Error('bvc2 worker postMessage failed'));
    }
  });
}

async function uploadDramaH264(
  videoId: string,
  quality: string,
  buffer: ArrayBuffer,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch(withDramaAuthToken(dramaCacheUploadUrl(videoId, quality)), {
    method: 'POST',
    headers: { 'Content-Type': 'video/mp4' },
    body: buffer,
    signal,
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`离线 H.264 保存失败 (${response.status})${detail ? `：${detail.slice(0, 120)}` : ''}`);
  }
}

/**
 * 离线下载就绪后立即把需要转码的源片（VVC、以及本机不支持原生解码的 HEVC）
 * 转成 H.264 并回传服务端缓存。已有 H.264 缓存或无需转码时直接返回。
 */
export async function ensureDramaOfflineH264(
  videoId: string,
  quality: string,
  options: Bvc2TranscodeOptions = {},
): Promise<OfflineH264Result> {
  const { signal, onProgress } = options;
  if (signal?.aborted) throw abortError();
  const codec = await probeDramaPlaybackCodec(videoId, quality, signal);
  if (!needsDramaH264Transcode(codec)) {
    return { transcoded: false, codec };
  }
  onProgress?.(0);
  const sourceUrl = withDramaAuthToken(dramaSourceUrl(videoId, quality));
  const progress = (percent: number) => onProgress?.(Math.min(99, Math.max(0, percent)));
  const run = (cores: number, decodeThreads: number, encodeThreads: number) => (
    runBvc2TranscodeWithPlan(sourceUrl, cores, decodeThreads, encodeThreads, {
      signal,
      corePreference: options.corePreference,
      onProgress: progress,
    })
  );
  const plan = resolveTranscodePlan(options.corePreference);
  let buffer: ArrayBuffer;
  try {
    buffer = await run(plan.effectiveCores, plan.decode, plan.encode);
  } catch (error) {
    if (!isTranscodeOutOfMemoryError(error)) throw error;
    if (signal?.aborted) throw abortError();
    const fallbackCores = resolveOomFallbackCores(plan);
    if (fallbackCores === null) {
      throw new Error(formatTranscodeOomError(plan));
    }
    // 自动档整集转码 OOM：旧 worker 已在失败时终止，直接降档到 2 核重试一次。
    const threads = transcodeThreadPlan(fallbackCores);
    onProgress?.(0);
    try {
      buffer = await run(fallbackCores, threads.decode, threads.encode);
    } catch (retryError) {
      if (!isTranscodeOutOfMemoryError(retryError)) throw retryError;
      throw new Error(formatTranscodeOomError(plan));
    }
  }
  if (signal?.aborted) throw abortError();
  await uploadDramaH264(videoId, quality, buffer, signal);
  onProgress?.(100);
  return { transcoded: true, codec: 'h264' };
}
