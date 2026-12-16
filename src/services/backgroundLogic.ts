export type BackgroundFit = 'cover' | 'contain';
export type BackgroundMotion = 'none' | 'breathe' | 'drift' | 'float';

export interface BackgroundSettings {
  imageName: string;
  blur: number;
  opacity: number;
  fit: BackgroundFit;
  motion: BackgroundMotion;
  speed: number;
  dim: number;
}

export const BACKGROUND_LIMITS = {
  blur: { min: 0, max: 24 },
  opacity: { min: 0.05, max: 1 },
  speed: { min: 0.25, max: 2 },
  dim: { min: 0, max: 0.7 },
};

export const DEFAULT_BACKGROUND_SETTINGS: BackgroundSettings = {
  imageName: '',
  blur: 8,
  opacity: 0.55,
  fit: 'cover',
  motion: 'float',
  speed: 0.6,
  dim: 0.25,
};

export const BACKGROUND_MOTION_INTERVAL_MS = 80;

export const BACKGROUND_MOTIONS: { value: BackgroundMotion; label: string; hint: string }[] = [
  { value: 'none', label: '关闭', hint: '背景不响应鼠标' },
  { value: 'breathe', label: '柔光', hint: '鼠标附近出现柔和光晕' },
  { value: 'drift', label: '视差', hint: '背景随鼠标轻微移动' },
  { value: 'float', label: '跟随', hint: '视差与柔光同时响应' },
];

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function normalizeBackgroundSettings(
  raw: Partial<Record<keyof BackgroundSettings, unknown>> | null | undefined,
): BackgroundSettings {
  const d = DEFAULT_BACKGROUND_SETTINGS;
  const num = (value: unknown, min: number, max: number, fallback: number) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? clamp(parsed, min, max) : fallback;
  };
  const fit = raw?.fit === 'contain' || raw?.fit === 'cover' ? raw.fit : d.fit;
  const candidateMotion = raw?.motion;
  const motion = BACKGROUND_MOTIONS.some((item) => item.value === candidateMotion)
    ? candidateMotion as BackgroundMotion
    : d.motion;
  return {
    imageName: typeof raw?.imageName === 'string' ? raw.imageName.trim().slice(0, 160) : d.imageName,
    blur: Math.round(num(raw?.blur, BACKGROUND_LIMITS.blur.min, BACKGROUND_LIMITS.blur.max, d.blur)),
    opacity: Math.round(num(raw?.opacity, BACKGROUND_LIMITS.opacity.min, BACKGROUND_LIMITS.opacity.max, d.opacity) * 100) / 100,
    fit,
    motion,
    speed: Math.round(num(raw?.speed, BACKGROUND_LIMITS.speed.min, BACKGROUND_LIMITS.speed.max, d.speed) * 100) / 100,
    dim: Math.round(num(raw?.dim, BACKGROUND_LIMITS.dim.min, BACKGROUND_LIMITS.dim.max, d.dim) * 100) / 100,
  };
}

export function serializeBackgroundSettings(settings: BackgroundSettings): string {
  return JSON.stringify(normalizeBackgroundSettings(settings));
}

export function parseBackgroundSettings(raw: string | null | undefined): BackgroundSettings {
  if (!raw) return { ...DEFAULT_BACKGROUND_SETTINGS };
  try {
    const parsed = JSON.parse(raw);
    return normalizeBackgroundSettings(parsed && typeof parsed === 'object' ? parsed : null);
  } catch {
    return { ...DEFAULT_BACKGROUND_SETTINGS };
  }
}

export function backgroundMotionToken(settings: BackgroundSettings): {
  motion: BackgroundMotion;
  animationName: string;
  durationMs: number;
} {
  const normalized = normalizeBackgroundSettings(settings);
  if (normalized.motion === 'none') {
    return { motion: 'none', animationName: 'none', durationMs: 0 };
  }
  const animationName = {
    breathe: 'app-bg-breathe',
    drift: 'app-bg-drift',
    float: 'app-bg-float',
  }[normalized.motion];
  return {
    motion: normalized.motion,
    animationName,
    durationMs: Math.round(22000 / normalized.speed),
  };
}

export function backgroundShouldAnimate(options: {
  hasImage: boolean;
  motion: BackgroundMotion;
  paused: boolean;
  reducedMotion: boolean;
}): boolean {
  return options.hasImage && options.motion !== 'none' && !options.paused && !options.reducedMotion;
}

export interface BackgroundPointerResponse {
  translateX: number;
  translateY: number;
  scale: number;
  glowX: number;
  glowY: number;
  glowOpacity: number;
  transitionMs: number;
}

export function backgroundPointerResponse(
  settings: Pick<BackgroundSettings, 'motion' | 'speed'>,
  point: { x: number; y: number },
  viewport: { width: number; height: number },
): BackgroundPointerResponse {
  const normalized = normalizeBackgroundSettings(settings);
  if (normalized.motion === 'none') {
    return { translateX: 0, translateY: 0, scale: 1, glowX: point.x, glowY: point.y, glowOpacity: 0, transitionMs: 0 };
  }
  const nx = clamp((point.x / Math.max(1, viewport.width) - 0.5) * 2, -1, 1);
  const ny = clamp((point.y / Math.max(1, viewport.height) - 0.5) * 2, -1, 1);
  const strength = normalized.motion === 'breathe' ? 0.45 : normalized.motion === 'drift' ? 1.25 : 1.55;
  const amount = strength * normalized.speed;
  const glowOpacity = normalized.motion === 'drift' ? 0.08 : normalized.motion === 'breathe' ? 0.36 : 0.3;
  const moves = normalized.motion !== 'breathe';
  return {
    translateX: moves ? Math.round(-nx * amount * 1000) / 1000 : 0,
    translateY: moves ? Math.round(-ny * amount * 800) / 1000 : 0,
    scale: moves ? 1 + Math.round((0.018 + amount * 0.012) * 10000) / 10000 : 1,
    glowX: point.x,
    glowY: point.y,
    glowOpacity,
    transitionMs: Math.round(260 / normalized.speed),
  };
}
