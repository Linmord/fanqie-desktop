import type { DramaResolution } from '@/types';
import { readAuthToken } from './ws.ts';

/** 从 1080p / 540P / 4K 这类标签里取高度；取不到时按 0 处理。 */
export function resolutionHeight(label: string): number {
  const match = String(label || '').match(/(\d{3,4})/);
  if (match) return Number(match[1]);
  return /4k/i.test(label) ? 2160 : 0;
}

let nativeHevcSupport: boolean | null = null;

/**
 * 浏览器是否支持原生 HEVC（hvc1）播放。
 * 全模块共用同一份缓存结果：流地址 hevc=0/1 选档与转码判断必须一致。
 */
export function nativeHevcPlaybackSupported(): boolean {
  if (nativeHevcSupport != null) return nativeHevcSupport;
  if (typeof document === 'undefined') return false;
  try {
    const video = document.createElement('video');
    nativeHevcSupport = !!video.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"');
  } catch {
    nativeHevcSupport = false;
  }
  return nativeHevcSupport;
}

const VVC_CODECS = new Set(['vvc', 'vvc1', 'vvc2', 'vvc3', 'h266', 'bvc2', 'bytevc2']);
const HEVC_CODECS = new Set(['hevc', 'h265', 'hvc1', 'hev1', 'bytevc1']);
const H264_CODECS = new Set(['h264', 'avc1', 'avc3']);

function normalizedCodec(codec: string | undefined): string {
  return String(codec || '').trim().toLowerCase();
}

export function isDramaVVCCodec(codec: string | undefined): boolean {
  return VVC_CODECS.has(normalizedCodec(codec));
}

export function isDramaHEVCCodec(codec: string | undefined): boolean {
  return HEVC_CODECS.has(normalizedCodec(codec));
}

export function isDramaH264Codec(codec: string | undefined): boolean {
  return H264_CODECS.has(normalizedCodec(codec));
}

/** 是否需要转成 H.264：VVC 一律要转，HEVC 只在客户端不支持原生解码时转。 */
export function dramaNeedsH264ForCodec(
  codec: string | undefined,
  nativeHevcSupported = false,
): boolean {
  return isDramaVVCCodec(codec) || (isDramaHEVCCodec(codec) && !nativeHevcSupported);
}

/** 分辨率选项里的格式标注：VVC 固定转 MP4，HEVC 按原生支持能力决定是否转 MP4。 */
export function dramaPlaybackFormatLabel(
  codec: string | undefined,
  nativeHevcSupported = false,
): string {
  const c = normalizedCodec(codec);
  if (!c) return '';
  if (isDramaVVCCodec(c)) return 'VVC→MP4';
  if (isDramaHEVCCodec(c)) return nativeHevcSupported ? 'HEVC' : 'HEVC→MP4';
  if (isDramaH264Codec(c)) return 'H.264';
  if (c === 'av1') return 'AV1';
  return c.toUpperCase();
}

/** 浏览器原生支持的编码；VVC 由 WASM 转成 H.264/MP4 后交给原生 video 播放。 */
export function isDirectPlayableDramaCodec(codec: string | undefined): boolean {
  const c = normalizedCodec(codec);
  if (!c) return true;
  if (isDramaVVCCodec(c)) return false;
  return isDramaHEVCCodec(c) || isDramaH264Codec(c);
}

/**
 * 选清晰度：
 * - 没设置过（preferred 为空）→ 最高档
 * - 设置过但这一集没有该档 → 选高度最接近的（同距离优先更高）
 */
export function pickDramaQuality(
  resolutions: DramaResolution[] | undefined,
  preferred: string,
): string {
  const list = (resolutions || []).filter((item) => item && item.label);
  if (!list.length) return '';
  const want = String(preferred || '').trim();
  const exact = list.find((item) => item.label.toLowerCase() === want.toLowerCase());
  if (exact) return exact.label;
  let best = list[0];
  for (const item of list) {
    const itemH = item.height || resolutionHeight(item.label);
    const bestH = best.height || resolutionHeight(best.label);
    if (itemH > bestH || (itemH === bestH && item.bitrate > best.bitrate)) best = item;
  }
  if (!want) return best.label;
  const target = resolutionHeight(want);
  if (!target) return best.label;
  let nearest = list[0];
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const item of list) {
    const h = item.height || resolutionHeight(item.label);
    const distance = Math.abs(h - target);
    const nearestH = nearest.height || resolutionHeight(nearest.label);
    if (distance < nearestDistance || (distance === nearestDistance && h > nearestH)) {
      nearest = item;
      nearestDistance = distance;
    }
  }
  return nearest.label;
}

/** 给播放器显示用：自动档实际落到哪一档。 */
export function dramaQualityLabel(
  resolutions: DramaResolution[] | undefined,
  preferred: string,
): string {
  return pickDramaQuality(resolutions, preferred) || '原始';
}

/**
 * 播放用清晰度：不再按编码偷换档位；实际档位不可用时由后端按高度回退。
 */
export function pickDramaPlaybackQuality(
  resolutions: DramaResolution[] | undefined,
  preferred: string,
): string {
  return pickDramaQuality(resolutions, preferred);
}

/**
 * 下载清晰度：显式选择原样保留，由后端对每集做可播放回退；自动档才取当前集最高可播放档。
 */
export function resolveDramaDownloadQuality(
  resolutions: DramaResolution[] | undefined,
  preferred: string,
): string {
  const selected = String(preferred || '').trim();
  if (selected) return selected;
  return pickDramaPlaybackQuality(resolutions, '');
}

export interface DramaStreamChoice {
  videoId: string;
  quality: string;
}

/**
 * 播放流只在切集时锁定一次实际档位。后续补齐清晰度元数据只更新菜单，
 * 不能改写已经起播的流地址，否则原生 video 会被重新 load。
 */
export function latchDramaStreamQuality(
  choice: DramaStreamChoice,
  videoId: string,
  resolutions: DramaResolution[] | undefined,
  preferred: string,
): DramaStreamChoice {
  if (!videoId) return { videoId: '', quality: '' };
  if (choice.videoId === videoId) return choice;
  const list = (resolutions || []).filter((item) => item && item.label);
  const wanted = String(preferred || '').trim();
  // 切到本地已缓存的集时清晰度元数据可能还没到；先按用户偏好起播，
  // 等元数据补回来只更新菜单，不改写已经锁定的流地址。
  const quality = list.length ? pickDramaPlaybackQuality(list, wanted) : wanted;
  return { videoId, quality };
}

/**
 * 播放流地址只由锁定的档位决定，与分辨率列表是否已补齐无关。
 * 否则未缓存新剧起播后补回分辨率列表时，同一集的 src 会从无参变成带 ?q=，
 * 原生 video 会重新加载并从开头重播。
 *
 * 在线流一律带 hevc=0/1 参数（与后端 /drama-stream 选档契约一致）：
 * hevc=1 表示浏览器原生支持 HEVC，后端优先选免转码编码；
 * hevc=0 表示不支持，后端优先选 H.264，避免前端拿到 HEVC 后再整集转码。
 */
export function dramaStreamUrl(
  videoId: string,
  lockedQuality: string,
  online = true,
  nativeHevc: boolean = nativeHevcPlaybackSupported(),
): string {
  const id = String(videoId || '').trim();
  if (!id) return '';
  const path = `/drama-stream/${encodeURIComponent(id)}`;
  if (!online) return path;
  const quality = String(lockedQuality || '').trim();
  const hevc = nativeHevc ? '1' : '0';
  if (!quality) return `${path}?hevc=${hevc}`;
  return `${path}?q=${encodeURIComponent(quality)}&hevc=${hevc}`;
}

/**
 * 给媒体/接口 URL 拼上鉴权 `token` query 参数（后端对 drama-* 路由带 token 放行）。
 * 拿不到 token 或 URL 已带 token 时原样返回，不破坏已有相对地址与测试断言。
 */
export function withDramaAuthToken(url: string, token: string = readAuthToken()): string {
  const raw = String(url || '');
  if (!raw) return raw;
  const trimmed = String(token || '').trim();
  if (!trimmed) return raw;
  const hashIndex = raw.indexOf('#');
  const base = hashIndex >= 0 ? raw.slice(0, hashIndex) : raw;
  const hash = hashIndex >= 0 ? raw.slice(hashIndex) : '';
  if (/(?:[?&])token=/.test(base)) return raw;
  const sep = base.includes('?') ? '&' : '?';
  return `${base}${sep}token=${encodeURIComponent(trimmed)}${hash}`;
}

/** 从 /drama-stream 地址里取回 videoId，用于判断是否同集换源。 */
export function dramaStreamVideoId(url: string): string {
  const raw = String(url || '').trim();
  if (!raw) return '';
  let pathname = raw;
  try {
    pathname = new URL(raw, 'http://localhost').pathname;
  } catch {
    /* keep raw */
  }
  const prefix = '/drama-stream/';
  if (!pathname.startsWith(prefix)) return '';
  const segment = pathname.slice(prefix.length).split('/')[0] || '';
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}
