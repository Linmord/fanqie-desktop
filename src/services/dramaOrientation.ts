/**
 * 短剧播放方向（自动 / 横屏 / 竖屏）设置元数据与纯逻辑。
 *
 * 纯函数模块：不依赖浏览器/Node 全局，可被前端与 node:test 直接导入。
 */

export const DRAMA_ORIENTATIONS = ['auto', 'landscape', 'portrait'] as const;
export type DramaOrientation = (typeof DRAMA_ORIENTATIONS)[number];

export const DRAMA_ORIENTATION_LABEL: Record<DramaOrientation, string> = {
  auto: '自动',
  landscape: '横屏',
  portrait: '竖屏',
};

export const DRAMA_ORIENTATION_OPTIONS: ReadonlyArray<{
  value: DramaOrientation;
  label: string;
}> = DRAMA_ORIENTATIONS.map((value) => ({ value, label: DRAMA_ORIENTATION_LABEL[value] }));

/**
 * 归一化播放方向：缺省、null、非法值一律回落到 auto。
 * 也接受偏好对象（取其中的 orientation 字段），便于兼容旧版本无该字段的 playerPrefs。
 */
export function normalizeDramaOrientation(raw: unknown): DramaOrientation {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>).orientation
    : raw;
  return DRAMA_ORIENTATIONS.includes(value as DramaOrientation)
    ? value as DramaOrientation
    : 'auto';
}

/**
 * 按实际视频宽高判断是否为竖屏视频：高 > 宽为竖屏；宽 >= 高（含正方形）为横屏。
 * 宽高缺失/非法（<= 0 或非有限数）时保守按横屏，避免误判。
 */
export function isPortraitVideo(width: unknown, height: unknown): boolean {
  const w = typeof width === 'number' && Number.isFinite(width) ? width : 0;
  const h = typeof height === 'number' && Number.isFinite(height) ? height : 0;
  if (w <= 0 || h <= 0) return false;
  return h > w;
}

/**
 * 按设置档位与实际视频宽高解析是否使用竖屏布局：
 * - portrait / landscape 为强制档，忽略宽高；
 * - auto 按实际视频宽高判定（无效尺寸默认横屏）。
 */
export function resolveDramaOrientationPortrait(
  orientation: DramaOrientation | null | undefined,
  width: unknown,
  height: unknown,
): boolean {
  const mode = normalizeDramaOrientation(orientation);
  if (mode === 'portrait') return true;
  if (mode === 'landscape') return false;
  return isPortraitVideo(width, height);
}
