import type { DramaResolution } from '@/types';

/** 从 1080p / 540P / 4K 这类标签里取高度；取不到时按 0 处理。 */
export function resolutionHeight(label: string): number {
  const match = String(label || '').match(/(\d{3,4})/);
  if (match) return Number(match[1]);
  return /4k/i.test(label) ? 2160 : 0;
}

/** 浏览器能直接硬解的编码；bytevc2/VVC 只能走网关转码。 */
export function isDirectPlayableDramaCodec(codec: string | undefined): boolean {
  const c = String(codec || '').trim().toLowerCase();
  if (!c) return true;
  return c === 'h264' || c === 'avc1' || c === 'avc3'
    || c === 'hevc' || c === 'h265' || c === 'hvc1' || c === 'hev1'
    || c === 'bytevc1';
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
 * 播放用清晰度：优先按偏好选；如果选中的是浏览器不能解的 VVC 而同一集另有
 * HEVC/H.264 档，改选最接近的可直接播放档，避免选到浏览器不能解的 VVC 档。
 */
export function pickDramaPlaybackQuality(
  resolutions: DramaResolution[] | undefined,
  preferred: string,
): string {
  const base = pickDramaQuality(resolutions, preferred);
  if (!base) return '';
  const list = (resolutions || []).filter((item) => item && item.label);
  const current = list.find((item) => item.label === base);
  if (!current || isDirectPlayableDramaCodec(current.codec)) return base;
  const direct = list.filter((item) => isDirectPlayableDramaCodec(item.codec));
  if (!direct.length) return base;
  const target = current.height || resolutionHeight(current.label) || resolutionHeight(preferred);
  let best = direct[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const item of direct) {
    const h = item.height || resolutionHeight(item.label);
    const distance = target > 0 ? Math.abs(h - target) : -h;
    const bestH = best.height || resolutionHeight(best.label);
    if (distance < bestDistance
      || (distance === bestDistance && (h > bestH || (h === bestH && item.bitrate > best.bitrate)))) {
      best = item;
      bestDistance = distance;
    }
  }
  return best.label;
}
