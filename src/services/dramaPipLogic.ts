/**
 * 短剧画中画三方（主播放器 / 页内画中画 / 原生独立窗口）共用的纯逻辑。
 * 尺寸与同步状态的计算抽在这里，方便单测，UI 只负责发命令。
 */

export type PipMode = 'main' | 'inpage' | 'native';

/** 外层可以把自己的 <video> 元素借给浮窗：传 host 后 DramaInPagePip 直接 appendChild 同一元素续播。 */
export interface DramaPipSnapshot {
  seriesId: string;
  videoId: string;
  index: number;
  title: string;
  time: number;
  playing: boolean;
  rate: number;
  danmakuOn: boolean;
  /** 用户选的清晰度标签，空字符串表示自动 */
  quality: string;
  /** 自动档实际落到的清晰度 */
  effectiveQuality: string;
  portrait: boolean;
  fullscreen: boolean;
  inPageFullscreen: boolean;
  /** 浮窗续播下一集需要分集表（可选） */
  episodes?: { videoId: string; index: number; needUnlock: boolean }[];
  autoNext?: boolean;
  width?: number;
  height?: number;
}

export interface DramaPipAck {
  seq: number;
  mode: PipMode;
  seriesId: string;
  videoId: string;
  /** 权威端当前播放进度（秒） */
  time: number;
  playing: boolean;
  rate: number;
  danmakuOn: boolean;
  quality: string;
  effectiveQuality: string;
  portrait: boolean;
  fullscreen: boolean;
  inPageFullscreen: boolean;
  width: number;
  height: number;
}

export const DRAMA_PIP_SYNC_EVENT = 'fanqie:drama-pip-sync';
export const DRAMA_PIP_MODE_EVENT = 'fanqie:drama-pip-mode';

export type DramaPipSyncDetail = {
  type: 'volume' | 'prefs' | 'state';
  payload?: Record<string, unknown>;
};

function finiteNumber(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** 倍速统一钳到播放器合法区间，避免窗口间传错倍速导致样式/播速异常。 */
export function clampPipRate(value: unknown): number {
  const rate = finiteNumber(value, 1);
  return Math.min(3, Math.max(0.5, rate));
}

/**
 * 页内浮窗的序号仲裁：每次激活（进页内 / 进原生 / 回主播放器）seq 递增，
 * 旧序号的播放器一律视为失效。这样同一时刻只有一个真播放，不会双音轨。
 */
export function nextPipSeq(seq: number): number {
  const n = Math.trunc(finiteNumber(seq, 0));
  return n >= 0 && Number.isSafeInteger(n) ? n + 1 : 1;
}

export function isCurrentPipSeq(seq: number, ownerSeq: number): boolean {
  return Number.isFinite(seq) && Number.isFinite(ownerSeq) && seq === ownerSeq && seq > 0;
}

export interface PipCornerRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 四角缩放的默认尺寸：优先接近 16:9（或 9:16 竖屏），并按视口钳制。 */
export function defaultPipSize(opts: {
  viewportWidth: number;
  viewportHeight: number;
  ratio: number;
  baseWidth?: number;
  baseHeight?: number;
}): { width: number; height: number } {
  const vw = Math.max(320, Math.round(finiteNumber(opts.viewportWidth, 1280)));
  const vh = Math.max(240, Math.round(finiteNumber(opts.viewportHeight, 720)));
  const ratio = finiteNumber(opts.ratio, 16 / 9);
  const safeRatio = ratio > 0 ? ratio : 16 / 9;
  let width = Math.round(finiteNumber(opts.baseWidth, 0));
  let height = Math.round(finiteNumber(opts.baseHeight, 0));
  if (!(width > 0) || !(height > 0)) {
    if (safeRatio >= 1) {
      width = Math.round(Math.min(vw * 0.36, 480) || 360);
      height = Math.round(width / safeRatio);
    } else {
      height = Math.round(Math.min(vh * 0.58, 560) || 480);
      width = Math.round(height * safeRatio);
    }
  }
  const clamped = clampPipRect(
    { left: 0, top: 0, width, height },
    { width: vw, height: vh },
    { minWidth: 168, minHeight: 96 },
  );
  return { width: Math.round(clamped.width), height: Math.round(clamped.height) };
}

/**
 * 四角拖动缩放：固定宽高比（视频比例），以对角为锚点，按拖动点计算新尺寸，
 * 再钳到最小/最大尺寸与视口。用纯函数方便单测。
 */
export function resizePipFromCorner(opts: {
  corner: 'nw' | 'ne' | 'sw' | 'se';
  start: PipCornerRect;
  pointer: { x: number; y: number };
  viewport: { width: number; height: number };
  ratio: number;
  minWidth?: number;
  minHeight?: number;
  maxWidth?: number;
  maxHeight?: number;
}): PipCornerRect {
  const ratio = finiteNumber(opts.ratio, 16 / 9);
  const safeRatio = ratio > 0 ? ratio : 16 / 9;
  const minWidth = Math.max(80, Math.round(finiteNumber(opts.minWidth, 168)));
  const minHeight = Math.max(48, Math.round(finiteNumber(opts.minHeight, 96)));
  const vw = Math.max(minWidth, Math.round(finiteNumber(opts.viewport.width, 1024)));
  const vh = Math.max(minHeight, Math.round(finiteNumber(opts.viewport.height, 720)));
  const maxWidth = Math.max(minWidth, Math.round(Math.min(finiteNumber(opts.maxWidth, vw), vw)));
  const maxHeight = Math.max(minHeight, Math.round(Math.min(finiteNumber(opts.maxHeight, vh), vh)));
  const start = opts.start;
  const px = finiteNumber(opts.pointer.x, start.left);
  const py = finiteNumber(opts.pointer.y, start.top);
  const right = start.left + start.width;
  const bottom = start.top + start.height;
  let width = start.width;
  let height = start.height;
  switch (opts.corner) {
    case 'se':
      width = px - start.left;
      height = py - start.top;
      break;
    case 'sw':
      width = right - px;
      height = py - start.top;
      break;
    case 'ne':
      width = px - start.left;
      height = bottom - py;
      break;
    case 'nw':
      width = right - px;
      height = bottom - py;
      break;
  }
  // 按比例取两者中更接近手势的那个边为准（水平拖动更主导时用宽度，竖直更主导时用高度）
  const dx = Math.abs(width - start.width);
  const dy = Math.abs(height - start.height);
  if (dy >= dx && height > 0) width = height * safeRatio;
  else if (width > 0) height = width / safeRatio;
  const clampedWidth = Math.min(Math.max(Math.round(width), minWidth), maxWidth);
  const clampedHeight = Math.min(Math.max(Math.round(clampedWidth / safeRatio), Math.round(minWidth / safeRatio)), maxHeight);
  const rawW = Math.min(Math.max(clampedHeight * safeRatio, minWidth), maxWidth);
  const rawH = Math.min(Math.max(rawW / safeRatio, minHeight), maxHeight);
  // 优先满足高度上限：按高度回算宽度并钳到上限，避免小视口下宽*高*比溢出视口。
  const finalWidth = Math.min(Math.max(rawH * safeRatio, minWidth), maxWidth);
  const finalHeight = rawH;
  const w = Math.round(finalWidth);
  const h = Math.round(finalHeight);
  let left = start.left;
  let top = start.top;
  if (opts.corner === 'sw' || opts.corner === 'nw') left = right - w;
  if (opts.corner === 'ne' || opts.corner === 'nw') top = bottom - h;
  return clampPipRect({ left, top, width: w, height: h }, { width: vw, height: vh }, { minWidth, minHeight, maxWidth, maxHeight });
}

/** 把矩形钳回视口内（四边都不越界），并尊重最小尺寸；位置越界时整块平移回视口内。 */
export function clampPipRect(
  rect: PipCornerRect,
  viewport: { width: number; height: number },
  opts: { minWidth?: number; minHeight?: number; maxWidth?: number; maxHeight?: number } = {},
): PipCornerRect {
  const minWidth = Math.max(80, Math.round(finiteNumber(opts.minWidth, 168)));
  const minHeight = Math.max(48, Math.round(finiteNumber(opts.minHeight, 96)));
  const vw = Math.max(1, Math.round(finiteNumber(viewport.width, 1024)));
  const vh = Math.max(1, Math.round(finiteNumber(viewport.height, 720)));
  const maxWidth = Math.max(minWidth, Math.min(Math.round(finiteNumber(opts.maxWidth, vw)), Math.max(vw, minWidth)));
  const maxHeight = Math.max(minHeight, Math.min(Math.round(finiteNumber(opts.maxHeight, vh)), Math.max(vh, minHeight)));
  const width = Math.min(Math.max(Math.round(finiteNumber(rect.width, minWidth)), minWidth), maxWidth, vw);
  const height = Math.min(Math.max(Math.round(finiteNumber(rect.height, minHeight)), minHeight), maxHeight, vh);
  const maxLeft = Math.max(0, vw - width);
  const maxTop = Math.max(0, vh - height);
  const left = Math.min(Math.max(Math.round(finiteNumber(rect.left, 0)), 0), maxLeft);
  const top = Math.min(Math.max(Math.round(finiteNumber(rect.top, 0)), 0), maxTop);
  return { left, top, width, height };
}

/** 页内浮窗在窄屏下自动缩小，避免挡死右侧切集控件（DRAMA_EP_RAIL 安全区）。 */
export function inPagePipSizeForViewport(opts: {
  viewportWidth: number;
  viewportHeight: number;
  ratio: number;
}): { width: number; height: number } {
  const vw = Math.max(280, Math.round(finiteNumber(opts.viewportWidth, 1024)));
  const vh = Math.max(220, Math.round(finiteNumber(opts.viewportHeight, 720)));
  const ratio = finiteNumber(opts.ratio, 16 / 9);
  const safeRatio = ratio > 0 ? ratio : 16 / 9;
  // 最窄时宽度收到视口的 44%，给右侧切集条留空。
  const maxWidth = Math.round(Math.min(vw * 0.62, 560));
  const maxHeight = Math.round(Math.min(vh * 0.58, 560));
  let width = Math.round(Math.min(360, maxWidth));
  let height = Math.round(width / safeRatio);
  if (height > maxHeight) {
    height = maxHeight;
    width = Math.round(height * safeRatio);
  }
  if (vw < 520) {
    width = Math.round(Math.min(width, vw * 0.44));
    height = Math.round(width / safeRatio);
  }
  return {
    width: Math.min(Math.max(width, 168), Math.max(168, maxWidth)),
    height: Math.min(Math.max(height, 96), Math.max(96, maxHeight)),
  };
}

export function buildPipSnapshotLabel(snap: Pick<DramaPipSnapshot, 'title' | 'index'>): string {
  const title = (snap.title || '短剧').trim() || '短剧';
  return snap.index > 0 ? `${title} · 第 ${snap.index} 集` : title;
}
