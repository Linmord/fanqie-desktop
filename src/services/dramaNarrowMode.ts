/**
 * 短剧模式纯逻辑。
 *
 * 阈值 760px 的来源：桌面壳（fanqie-go/cmd/fanqie-app/main.go）只用
 * webview.SetSize(1280, 820) 设初始尺寸，没有 MinWidth / MinSize 限制，窗口可被拖到任意窄；
 * 所以「应用允许的最窄宽度」在前端就只剩断点：≤820px 侧栏折叠（index.css /
 * Layout 的 max-width:820px），≤760px 竖屏剧场（drama-theater-mobile.css）。
 * 选 760 是因为那才是短剧页自己的最窄布局（手机式播放器），非新造魔法数字。
 * 窗口宽度即视口宽度，在 WebView 里两者一致。
 */

/** 触发宽度上限 760px，与现有断点一致 */
export const DRAMA_NARROW_MAX_WIDTH = 760;

/** 进入跟随位移的竖直门槛（8px）：未过此值不认定为拖拽 */
export const DRAMA_DRAG_ACTIVATION_PX = 8;

/** 拖拽松手切集阈值（56px）：与原触摸滑动门槛 42px 同量级，略放宽防误触 */
export const DRAMA_DRAG_SWITCH_THRESHOLD_PX = 56;

/** 竖直须超过横向 1.5 倍才认定切集手势 */
export const DRAMA_DRAG_DIRECTION_RATIO = 1.5;

/** 跟随位移上限（播放器高度 62%） */
export const DRAMA_DRAG_MAX_FOLLOW_RATIO = 0.62;

/** 刚到手指时只跟 55%，越接近阈值越跟手（1.0），避免过阈值时画面突然跳一段 */
export const DRAMA_DRAG_DAMP_MIN_RATIO = 0.55;

export type DramaDragDirection = 'next' | 'prev' | null;

/** 竖直拖拽方向：上拉=下一集、下滑=上一集；斜拖不认定（同原触摸滑动约定，门槛略严） */
export function dramaDragDirection(
  dy: number,
  dx: number,
  thresholdPx: number = DRAMA_DRAG_SWITCH_THRESHOLD_PX,
): DramaDragDirection {
  if (!Number.isFinite(dy) || !Number.isFinite(dx)) return null;
  if (Math.abs(dy) < thresholdPx) return null;
  if (Math.abs(dy) <= Math.abs(dx) * DRAMA_DRAG_DIRECTION_RATIO) return null;
  return dy < 0 ? 'next' : 'prev';
}

/** 是否认定竖直拖拽意图（越过跟随门槛后开始跟随画面位移） */
export function dramaDragIsVerticalIntent(
  dy: number,
  dx: number,
  activationPx: number = DRAMA_DRAG_ACTIVATION_PX,
): boolean {
  if (!Number.isFinite(dy) || !Number.isFinite(dx)) return false;
  if (Math.abs(dy) < activationPx) return false;
  return Math.abs(dy) > Math.abs(dx) * DRAMA_DRAG_DIRECTION_RATIO;
}

/** 阻尼系数：0 → 0.55（几乎不动），阈值 → 1（完全跟手）；过阈值保持 1 */
export function dramaDragDampRatio(
  dy: number,
  thresholdPx: number = DRAMA_DRAG_SWITCH_THRESHOLD_PX,
): number {
  if (!Number.isFinite(dy) || !Number.isFinite(thresholdPx) || thresholdPx <= 0) {
    return DRAMA_DRAG_DAMP_MIN_RATIO;
  }
  const progress = Math.min(1, Math.abs(dy) / thresholdPx);
  return DRAMA_DRAG_DAMP_MIN_RATIO + (1 - DRAMA_DRAG_DAMP_MIN_RATIO) * progress;
}

/** 画面跟随位移：按进度阻尼并钳制在可视高度比例内，松手回弹到 0 */
export function dramaDragFollowOffset(
  dy: number,
  hostHeight: number,
  thresholdPx: number = DRAMA_DRAG_SWITCH_THRESHOLD_PX,
): number {
  if (!Number.isFinite(dy) || !Number.isFinite(hostHeight) || hostHeight <= 0) return 0;
  const maxFollow = hostHeight * DRAMA_DRAG_MAX_FOLLOW_RATIO;
  const soft = dy * dramaDragDampRatio(dy, thresholdPx);
  if (soft > maxFollow) return maxFollow;
  if (soft < -maxFollow) return -maxFollow;
  return soft;
}

/** 窗口宽度是否落入短剧模式阈值内 */
export function isDramaNarrowWidth(width: number): boolean {
  return Number.isFinite(width) && width > 0 && width <= DRAMA_NARROW_MAX_WIDTH;
}

export interface DramaFullscreenStates {
  manualFullscreen: boolean;
  manualInPageFullscreen: boolean;
  narrowMode: boolean;
}

export interface DramaEffectiveFullscreen {
  fullscreen: boolean;
  inPageFullscreen: boolean;
  playerFullscreen: boolean;
}

/** 合成全屏状态：手动播放器全屏 > 手动页内全屏 > 最窄自动页内全屏；拉宽即恢复 */
export function resolveDramaFullscreen(
  states: DramaFullscreenStates,
): DramaEffectiveFullscreen {
  const { manualFullscreen, manualInPageFullscreen, narrowMode } = states;
  if (manualFullscreen && !manualInPageFullscreen) {
    return { fullscreen: true, inPageFullscreen: false, playerFullscreen: true };
  }
  if (manualFullscreen && manualInPageFullscreen) {
    return { fullscreen: true, inPageFullscreen: true, playerFullscreen: false };
  }
  if (narrowMode) {
    return { fullscreen: true, inPageFullscreen: true, playerFullscreen: false };
  }
  return { fullscreen: false, inPageFullscreen: false, playerFullscreen: false };
}

/** 右侧切集条在全屏/短剧模式下是否常驻 */
export function dramaRailStaysVisible(effective: DramaEffectiveFullscreen): boolean {
  return effective.inPageFullscreen || effective.playerFullscreen;
}
