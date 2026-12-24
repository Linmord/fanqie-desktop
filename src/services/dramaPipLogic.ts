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
  /** 当前片源的清晰度标签列表：页内浮窗靠它渲染分辨率菜单，不必回头读播放页 */
  resolutions?: string[];
  width?: number;
  height?: number;
}

/**
 * 短剧页挂载时判断页内浮窗是否属于「别的剧」：是的话必须就地清理，
 * 否则换剧后 store 里留着上一部剧的 snapshot/savedView，离开本剧时收窗逻辑失效，
 * 之后到了非短剧页还会拿旧快照重新起播上一部剧。
 */
export function shouldResetInPagePipForSeries(
  mode: PipMode,
  snapshot: Pick<DramaPipSnapshot, 'seriesId'> | null,
  seriesId: string,
): boolean {
  if (mode !== 'inpage' || !snapshot) return false;
  const target = String(seriesId || '');
  if (!target) return false;
  return snapshot.seriesId !== target;
}

/**
 * 画中画偏好监听的「读最新回调」容器：effect 只挂载一次，回调经 ref.current 取最新一份，
 * 避免换集/换源后还调用首次渲染捕获的 onQualityChange（会带旧的 data.videoId、resolutions）。
 */
export interface LatestRef<T> {
  current: T;
}

/** 把远端画质偏好交给最新的回调；回调缺失或档位不是字符串时返回 false。 */
export function applyRemotePipQuality(
  handlerRef: LatestRef<((quality: string) => void) | null | undefined>,
  quality: unknown,
): boolean {
  if (typeof quality !== 'string') return false;
  const handler = handlerRef.current;
  if (!handler) return false;
  handler(quality);
  return true;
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

/**
 * 页内浮窗的显示条件：mode 为 inpage 且有快照即可。
 * 浏览器模式在播放页上点画中画改走原生视频 PiP，
 * 页内浮窗只承接「离开短剧播放页」的收窗（以及回到播放页时的恢复）。
 */
export function shouldRenderInPagePip(mode: PipMode, snapshot: DramaPipSnapshot | null): boolean {
  return mode === 'inpage' && snapshot != null;
}

/** 浏览器模式点画中画走哪条路：有 Go 桥优先桌面壳无边框窗口；否则有原生视频 PiP 能力就用 video PiP。 */
export type PipEntryMode = 'native-window' | 'video' | 'none';

export function pipEntryModeFor(
  win: { goPipOpen?: unknown } | null | undefined,
  video: { requestPictureInPicture?: unknown; disablePictureInPicture?: boolean } | null | undefined,
): PipEntryMode {
  if (!win) return 'none';
  if (typeof win.goPipOpen === 'function') return 'native-window';
  if (
    video
    && typeof video.requestPictureInPicture === 'function'
    && video.disablePictureInPicture !== true
  ) {
    return 'video';
  }
  return 'none';
}

/** 原生视频 PiP 的开关决策：已在 PiP 里再点就退出；否则按支持情况进入或如实提示不支持。 */
export type VideoPipToggleAction = 'enter' | 'exit' | 'unsupported';

export function videoPipToggleAction(opts: { active: boolean; supported: boolean }): VideoPipToggleAction {
  if (opts.active) return 'exit';
  return opts.supported ? 'enter' : 'unsupported';
}

/**
 * 离开短剧播放页时是否需要收成页内浮窗。
 * 原生视频 PiP / 桌面壳窗口正在播时，主播放器暂停且已有画中画接管，不再叠页内浮窗（防双播）。
 */
export function shouldEnterInPagePipOnLeave(opts: {
  pipMode: boolean;
  enteredInPage: boolean;
  nativeWindowActive: boolean;
  videoPipActive: boolean;
  mode: PipMode;
}): boolean {
  if (opts.pipMode || opts.enteredInPage) return false;
  if (opts.nativeWindowActive || opts.videoPipActive) return false;
  return opts.mode === 'main';
}

export function buildPipSnapshotLabel(snap: Pick<DramaPipSnapshot, 'title' | 'index'>): string {
  const title = (snap.title || '短剧').trim() || '短剧';
  return snap.index > 0 ? `${title} · 第 ${snap.index} 集` : title;
}

/**
 * 音量跨窗同步的信封。
 * - `origin` 是「发起这次变化」的窗口 id：只有发起方广播，收到的一方只应用、不回写，
 *   从结构上杜绝「主 → 窗 → 主 → …」的回声死循环。
 * - `stamp` 是单调序号（毫秒时间戳兜底）：同一对端的重复/回声据此丢弃，节流合并时也只留最新一版。
 */
export interface PipVolumeEnvelope {
  volume: number;
  muted: boolean;
  lastAudible: number;
  origin: string;
  stamp: number;
}

/** 单调递增的音量序号：本窗口内严格递增，同时保证不会比墙钟时间更旧。 */
export function nextVolumeStamp(previous: number, now = Date.now()): number {
  const base = Math.trunc(finiteNumber(previous, 0));
  const clock = Math.trunc(finiteNumber(now, 0));
  return Math.max(base + 1, clock);
}

export function volumeEnvelopeFromState(
  state: { volume: number; muted: boolean; lastAudible?: number },
  origin: string,
  stamp: number,
): PipVolumeEnvelope {
  const muted = state.muted === true;
  const volume = finiteNumber(state.volume, 1);
  const lastAudible = finiteNumber(state.lastAudible, 0);
  return {
    volume: Math.min(1, Math.max(0, volume)),
    muted,
    // 静音时 volume 仍保留可听音量，取消静音才能回到原档位（不再跳回 100%）
    lastAudible: Math.min(1, Math.max(0, lastAudible > 0 ? lastAudible : volume)),
    origin: String(origin || ''),
    stamp: Math.trunc(finiteNumber(stamp, 0)),
  };
}

/** 解析另一窗口写来的音量信封；缺 origin/stamp 的旧格式视为无效，交给调用方忽略。 */
export function parseVolumeEnvelope(raw: unknown): PipVolumeEnvelope | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.origin !== 'string' || !record.origin) return null;
  if (typeof record.stamp !== 'number' || !Number.isFinite(record.stamp)) return null;
  if (typeof record.volume !== 'number' || !Number.isFinite(record.volume)) return null;
  return volumeEnvelopeFromState(
    {
      volume: record.volume,
      muted: record.muted === true,
      lastAudible: typeof record.lastAudible === 'number' ? record.lastAudible : record.volume,
    },
    record.origin,
    record.stamp,
  );
}

/**
 * 防回声 + 去重：
 * 1. 自己发起的（origin === 本窗口）一律忽略 —— 回环在这一步被切断；
 * 2. 同一对端的重复/旧序号（同一个 stamp 又来了）一律忽略；
 * 3. 不同窗口之间按到达顺序取最新：两端时钟可能差几毫秒，跨 origin 不比较序号大小，
 *    否则刚开窗的一方会长时间「听不见」另一端的调节。
 */
export function shouldApplyVolumeEnvelope(
  envelope: PipVolumeEnvelope,
  local: { origin: string; stamp: number; volume: number; muted: boolean },
  localOriginId = local.origin,
): boolean {
  if (!envelope.origin) return false;
  if (envelope.origin === localOriginId) return false;
  if (local.origin === envelope.origin && envelope.stamp <= finiteNumber(local.stamp, 0)) return false;
  return true;
}

/** 节流合并：拖动音量时只把最新一版排进下一拍，避免每个像素都广播一次。 */
export function mergeVolumeEnvelope(
  pending: PipVolumeEnvelope | null,
  next: PipVolumeEnvelope,
): PipVolumeEnvelope {
  if (!pending) return next;
  if (next.stamp >= pending.stamp) return next;
  return pending;
}

/**
 * 页内浮窗的视频宽高比：优先用真实 video 元数据，其次快照里的宽高，最后退到竖屏/横屏约定。
 * 打开浮窗与存续期间都用它实时算尺寸，不依赖打开那一刻的快照。
 */
export function pipAspectRatio(opts: {
  videoWidth?: number;
  videoHeight?: number;
  width?: number;
  height?: number;
  portrait?: boolean;
}): number {
  const videoWidth = finiteNumber(opts.videoWidth, 0);
  const videoHeight = finiteNumber(opts.videoHeight, 0);
  if (videoWidth > 0 && videoHeight > 0) return videoWidth / videoHeight;
  const width = finiteNumber(opts.width, 0);
  const height = finiteNumber(opts.height, 0);
  if (width > 0 && height > 0) return width / height;
  return opts.portrait ? 9 / 16 : 16 / 9;
}

/** 按新宽高比重整浮窗尺寸：保持中心点，四边不出视口，再钳最小/最大尺寸。 */
export function fitPipRectToRatio(
  rect: PipCornerRect,
  ratio: number,
  viewport: { width: number; height: number },
  opts: { minWidth?: number; minHeight?: number } = {},
): PipCornerRect {
  const safeRatio = finiteNumber(ratio, 16 / 9) > 0 ? finiteNumber(ratio, 16 / 9) : 16 / 9;
  const minWidth = Math.max(80, Math.round(finiteNumber(opts.minWidth, 168)));
  const minHeight = Math.max(48, Math.round(finiteNumber(opts.minHeight, 96)));
  const currentRatio = rect.width > 0 && rect.height > 0 ? rect.width / rect.height : safeRatio;
  if (Math.abs(currentRatio - safeRatio) < 0.01) return clampPipRect(rect, viewport, { minWidth, minHeight });
  // 以「面积接近」为基准换比例，视觉上不会突然放大或缩得很小
  const area = Math.max(rect.width * rect.height, minWidth * minHeight);
  let width = Math.round(Math.sqrt(area * safeRatio));
  let height = Math.round(width / safeRatio);
  if (height < minHeight) {
    height = minHeight;
    width = Math.round(height * safeRatio);
  }
  if (width < minWidth) {
    width = minWidth;
    height = Math.round(width / safeRatio);
  }
  const centerX = rect.left + rect.width / 2;
  const centerY = rect.top + rect.height / 2;
  return clampPipRect(
    { left: Math.round(centerX - width / 2), top: Math.round(centerY - height / 2), width, height },
    viewport,
    { minWidth, minHeight },
  );
}
