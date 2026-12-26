/**
 * 全屏退出与分层 Esc 的纯逻辑 + 页面级协调器。
 *
 * 背景：桌面壳的原生全屏（Go webview 桥）、短剧页的本地全屏（播放器全屏 / 页内全屏 / 窄屏自动全屏）
 * 和各类浮层各自维护状态时，单靠「DOM 里存在某选择器」「桥查询失败返回 false」会互相遮挡：
 * - 关掉的 antd Modal 仍留在 DOM（display:none）里，存在性选择器会把 Esc 永久吞掉；
 * - 短剧本地全屏时按 F11 只切原生窗体，播放器全屏布局还在，看起来「退不出全屏」；
 * - 桥 isFullscreen 抛错时若当成 false 再取反，会把「退出」变成「重新进入」。
 *
 * 这里只放不依赖 React 的判断与状态，便于 Node 单测直接 import。
 */

export interface EscLayerState {
  /** 真实可见的浮层 / 抽屉 / 弹层（不是 DOM 里残留的隐藏节点） */
  overlayOpen: boolean;
  /** 浏览器元素全屏 document.fullscreenElement */
  documentFullscreen: boolean;
  /** 页面本地全屏：播放器全屏 / 页内全屏 / 窄屏自动全屏 */
  localFullscreen: boolean;
  /** 桌面壳原生窗体全屏 */
  nativeFullscreen: boolean;
}

export type EscDecision = 'overlay' | 'document' | 'local' | 'native' | 'none';

/** Esc 逐层决策：浮层优先，其次元素全屏，再本地全屏，最后单独的原生全屏 */
export function decideEscAction(state: EscLayerState): EscDecision {
  if (state.overlayOpen) return 'overlay';
  if (state.documentFullscreen) return 'document';
  if (state.localFullscreen) return 'local';
  if (state.nativeFullscreen) return 'native';
  return 'none';
}

/** 浮层选择器：与原先保持一致，但改为逐个检查真实可见性 */
export const FULLSCREEN_OVERLAY_SELECTORS = [
  '.ant-drawer-open',
  '.ant-modal-wrap',
  '.ant-popover:not(.ant-popover-hidden)',
  '.ant-select-dropdown:not(.ant-select-dropdown-hidden)',
  '.drama-fs-drawer',
] as const;

export interface OverlayBox {
  display: string;
  visibility: string;
  width: number;
  height: number;
}

/** 只有真正占据布局的浮层才算打开；隐藏/关闭动画残留的 Modal 不拦 Esc */
export function isVisibleOverlayBox(box: OverlayBox): boolean {
  if (box.display === 'none' || box.visibility === 'hidden' || box.visibility === 'collapse') {
    return false;
  }
  return Number.isFinite(box.width) && Number.isFinite(box.height) && box.width > 0 && box.height > 0;
}

/** 文档里是否存在真实可见的浮层（供 App / DramaControls 等 DOM 侧复用） */
export function hasVisibleFullscreenOverlay(doc: Document): boolean {
  for (const selector of FULLSCREEN_OVERLAY_SELECTORS) {
    const nodes = doc.querySelectorAll(selector);
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      const style = window.getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      if (isVisibleOverlayBox({
        display: style.display,
        visibility: style.visibility,
        width: rect.width,
        height: rect.height,
      })) {
        return true;
      }
    }
  }
  return false;
}

export type FullscreenHotkeyPlan = 'exit-local-and-native' | 'toggle-native';

/** F11 / 右上角热区在本地全屏激活时应一次退出本地全屏与原生全屏，而不是只切原生层 */
export function planFullscreenHotkey(localFullscreen: boolean): FullscreenHotkeyPlan {
  return localFullscreen ? 'exit-local-and-native' : 'toggle-native';
}

/** 短剧本地全屏的会话：记录进入前原生窗体全屏是否本来就开着（用户自己开的 F11 不该被退出） */
export interface DramaFullscreenSession {
  nativeWasOn: boolean;
}

/** 首次进入本地全屏时记录原生基线；已处于本地全屏（如页内→播放器）沿用最初基线 */
export function beginLocalFullscreenSession(
  current: DramaFullscreenSession | null,
  nativeNow: boolean,
): DramaFullscreenSession {
  return current ?? { nativeWasOn: nativeNow };
}

/** 退出本地全屏时只有在原生全屏是本次借来的（进入前没开）才归还 */
export function shouldReleaseBorrowedNative(session: DramaFullscreenSession | null): boolean {
  return !!session && !session.nativeWasOn;
}

/**
 * 进入本地全屏时的原生基线：
 * - 若本页的异步桥还在驱动原生全屏（在途 exit/enter），以最新期望为准，
 *   避免快速 exit→enter 时把「自己刚借出的原生全屏」误记成用户原本就开着；
 * - 队列已收敛则以最近确认的原生状态为准。
 */
export function resolveNativeFullscreenBaseline(
  confirmed: boolean | null,
  pendingDesired: boolean | null,
): boolean {
  return pendingDesired !== null ? pendingDesired : !!confirmed;
}

export interface NativeFullscreenCoordinatorBridge {
  /** 设置原生全屏并返回实际生效的状态；失败时抛错 */
  setFullScreen(on: boolean): Promise<boolean | void>;
  /** 权威查询当前原生全屏状态 */
  isFullScreen(): Promise<boolean>;
  /** 可选：壳自身的原子切换，返回切换后的权威状态 */
  toggleFullScreen?: () => Promise<boolean>;
}

export interface NativeFullscreenCoordinator {
  /** 请求原生全屏目标状态；所有桥调用串行执行，await 后按实际结果与最新期望校正 */
  request(on: boolean): Promise<void>;
  /** 切换原生全屏（方向在队列内由权威状态决定，不在状态未知时猜 false） */
  toggle(): Promise<void>;
  /** 外部 isFullScreen / onFullScreenChange 同步已确认状态 */
  observeNative(on: boolean): void;
  /** 最近一次由本页确认的原生全屏状态（桥返回值或外部事件） */
  confirmed(): boolean | null;
  /** 队列在途/排队时的最新期望；已收敛返回 null */
  pendingDesired(): boolean | null;
  /** 等待所有已排队桥调用收敛 */
  settle(): Promise<void>;
}

/**
 * 串行化原生全屏桥调用：
 * - 同一时刻最多只有一个桥调用在途，取消 busyRef 门闩也不会死锁；
 * - 只以桥返回的真实布尔状态（或权威查询）更新 applied，失败不假装已应用；
 * - 每次请求覆盖最新期望，前一次 await 返回后若期望已变化就继续校正，
 *   从而避免「在途 exit 覆盖新 enter」或「在途 enter 覆盖新 exit」；
 * - toggle 方向在队列内通过权威查询 / 原子 toggle 返回值确定，初始未知不猜。
 */
export function createNativeFullscreenCoordinator(
  bridge: NativeFullscreenCoordinatorBridge,
): NativeFullscreenCoordinator {
  let desired: boolean | null = null;
  let applied: boolean | null = null;
  let pendingToggle = false;
  let seq = 0;
  let tail: Promise<void> = Promise.resolve();

  const enqueue = (): Promise<void> => {
    const mySeq = ++seq;
    const job = tail.then(async () => {
      for (;;) {
        if (pendingToggle && desired === null) {
          // 优先用壳的原子 toggle 返回值作为权威状态，避免先猜方向再误发 setFullScreen
          if (bridge.toggleFullScreen) {
            let toggled: boolean | null = null;
            try {
              const result = await bridge.toggleFullScreen();
              if (typeof result === 'boolean') toggled = result;
            } catch {
              // 原子切换失败，退回权威查询
            }
            if (toggled !== null) {
              applied = toggled;
              pendingToggle = false;
              continue;
            }
          }
          let current: boolean;
          try {
            current = await bridge.isFullScreen();
          } catch {
            // 查询也失败：不猜方向，直接放弃本次 toggle
            if (seq === mySeq) {
              pendingToggle = false;
              desired = null;
            }
            return;
          }
          applied = current;
          pendingToggle = false;
          if (desired === null) desired = !current;
          continue;
        }
        if (desired === null || desired === applied) break;
        const target = desired;
        let actual: boolean;
        try {
          const result = await bridge.setFullScreen(target);
          actual = typeof result === 'boolean' ? result : await bridge.isFullScreen();
        } catch {
          // 桥失败不更新 applied，也不无限重试；新请求可重试
          if (seq === mySeq) desired = null;
          return;
        }
        applied = actual;
        if (actual !== target) {
          // 桥明确反馈未生效：以实际为准，停止本轮避免死循环
          if (seq === mySeq) desired = null;
          return;
        }
      }
      if (seq === mySeq) {
        pendingToggle = false;
        desired = null;
      }
    });
    tail = job.catch(() => undefined);
    return job;
  };

  return {
    request(on) {
      pendingToggle = false;
      desired = on;
      return enqueue();
    },
    toggle() {
      pendingToggle = true;
      desired = null;
      return enqueue();
    },
    observeNative(on) {
      if (desired === null && !pendingToggle) applied = on;
    },
    confirmed: () => applied,
    pendingDesired: () => desired,
    settle: () => tail,
  };
}

export interface NativeFullscreenBridge {
  fullscreen(on: boolean): Promise<boolean>;
  isFullscreen(): Promise<boolean>;
  toggle?: () => Promise<boolean>;
}

export interface NativeToggleOutcome {
  state: boolean | null;
  strategy: 'bridge-toggle' | 'bridge-set' | 'bridge-fail-safe-exit';
}

/**
 * 原生全屏切换：
 * - 新壳提供原子 toggle 时直接用它，返回权威状态；
 * - 旧壳先查询再设置；查询失败不再猜 false 取反，而是明确尝试退出（避免把退出变重新进入）；
 * - 任何一步桥异常都不向外抛「未处理」错误，让调用方至少保持页面可用。
 */
export async function toggleNativeFullscreenViaBridge(
  bridge: NativeFullscreenBridge,
): Promise<NativeToggleOutcome> {
  if (typeof bridge.toggle === 'function') {
    try {
      const next = await bridge.toggle();
      if (typeof next === 'boolean') {
        return { state: next, strategy: 'bridge-toggle' };
      }
    } catch {
      // 新绑定异常时退回旧路径
    }
  }
  let current: boolean;
  try {
    current = !!(await bridge.isFullscreen());
  } catch {
    try {
      const result = await bridge.fullscreen(false);
      return {
        state: typeof result === 'boolean' ? result : false,
        strategy: 'bridge-fail-safe-exit',
      };
    } catch {
      return { state: null, strategy: 'bridge-fail-safe-exit' };
    }
  }
  const target = !current;
  try {
    const result = await bridge.fullscreen(target);
    return {
      state: typeof result === 'boolean' ? result : target,
      strategy: 'bridge-set',
    };
  } catch {
    return { state: null, strategy: 'bridge-set' };
  }
}

/**
 * 页面级 Esc / 全屏协调器：App 的全局监听统一询问当前页面，
 * 避免 App 先退原生全屏、页面自己的 Esc 监听又同时动作造成双切。
 */
export interface PageEscapeController {
  /** 处理浮层/面板或本地全屏退出；消费了 Esc 返回 true */
  handleEscape(): boolean;
  /** 当前是否处于页面本地全屏（播放器/页内/窄屏自动） */
  isLocalFullscreen(): boolean;
  /** F11/热区：一次退出本地全屏并归还原生全屏 */
  exitAllFullscreen(): void;
}

let currentPageController: PageEscapeController | null = null;

export function registerPageEscapeController(controller: PageEscapeController): () => void {
  currentPageController = controller;
  return () => {
    if (currentPageController === controller) currentPageController = null;
  };
}

export function getPageEscapeController(): PageEscapeController | null {
  return currentPageController;
}

export function hasActiveLocalFullscreen(): boolean {
  return !!currentPageController?.isLocalFullscreen();
}

/** 本地全屏激活时一次退出本地+原生全屏；返回是否已处理 */
export function exitAllLocalFullscreen(): boolean {
  const controller = currentPageController;
  if (!controller) return false;
  if (planFullscreenHotkey(controller.isLocalFullscreen()) !== 'exit-local-and-native') return false;
  controller.exitAllFullscreen();
  return true;
}
