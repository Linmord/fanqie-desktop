import { create } from 'zustand';
import {
  DRAMA_PIP_MODE_EVENT,
  DRAMA_PIP_SYNC_EVENT,
  nextPipSeq,
  type DramaPipSnapshot,
  type PipMode,
} from '@/services/dramaPipLogic';

export type { DramaPipSnapshot, PipMode } from '@/services/dramaPipLogic';

interface DramaPipState {
  mode: PipMode;
  snapshot: DramaPipSnapshot | null;
  /** 当前权威播放器序号；切换模式时递增，旧持有者（上一播放器）必须停播。 */
  seq: number;
  /** 进入页内浮窗时记下的全屏/竖屏状态，回到播放页时还原。 */
  savedView: { portrait: boolean; fullscreen: boolean; inPageFullscreen: boolean } | null;
  enterInPage: (snap: DramaPipSnapshot) => number;
  enterNative: (snap: DramaPipSnapshot) => number;
  backToMain: (snap: DramaPipSnapshot) => number;
  exitPip: () => void;
  updateSnapshot: (patch: Partial<DramaPipSnapshot>) => void;
  setSavedView: (view: { portrait: boolean; fullscreen: boolean; inPageFullscreen: boolean } | null) => void;
  setSnapshot: (snap: DramaPipSnapshot) => void;
}

export const useDramaPip = create<DramaPipState>((set, get) => {
  const activate = (mode: PipMode, snap: DramaPipSnapshot) => {
    const seq = nextPipSeq(get().seq);
    set({ mode, snapshot: { ...snap }, seq });
    window.dispatchEvent(new CustomEvent(DRAMA_PIP_MODE_EVENT, { detail: { mode, seq } }));
    return seq;
  };
  return {
    mode: 'main',
    snapshot: null,
    seq: 0,
    savedView: null,
    enterInPage: (snap) => activate('inpage', snap),
    enterNative: (snap) => activate('native', snap),
    backToMain: (snap) => activate('main', snap),
    exitPip: () => {
      const seq = nextPipSeq(get().seq);
      set({ mode: 'main', snapshot: null, seq, savedView: null });
      window.dispatchEvent(new CustomEvent(DRAMA_PIP_MODE_EVENT, { detail: { mode: 'main', seq } }));
    },
    updateSnapshot: (patch) => {
      const snap = get().snapshot;
      if (!snap) return;
      set({ snapshot: { ...snap, ...patch } });
    },
    setSavedView: (view) => set({ savedView: view }),
    setSnapshot: (snap) => set({ snapshot: { ...snap } }),
  };
});

/** 跨窗口同步：独立画中画窗口与主窗口用 CustomEvent 无法直达，走 localStorage 同步。 */
export const DRAMA_PIP_VOLUME_KEY = 'fanqie.dramaPip.volume.v1';
export const DRAMA_PIP_PREFS_KEY = 'fanqie.dramaPip.prefs.v1';

export interface PipVolumePayload {
  volume: number;
  muted: boolean;
  lastAudible?: number;
  sourceId: string;
}

export interface PipPrefsPayload {
  rate?: number;
  danmakuOn?: boolean;
  quality?: string;
  sourceId: string;
}

const sourceId = Math.random().toString(36).slice(2, 10);

export function broadcastPipVolume(volume: number, muted: boolean, lastAudible?: number) {
  const payload: PipVolumePayload = { volume, muted, lastAudible, sourceId };
  window.dispatchEvent(new CustomEvent(DRAMA_PIP_SYNC_EVENT, { detail: { type: 'volume', payload } }));
  try {
    localStorage.setItem(DRAMA_PIP_VOLUME_KEY, JSON.stringify(payload));
  } catch { /* 本地存储不可用时只发窗内事件 */ }
}

export function broadcastPipPrefs(patch: Omit<PipPrefsPayload, 'sourceId'>) {
  const payload: PipPrefsPayload = { ...patch, sourceId };
  window.dispatchEvent(new CustomEvent(DRAMA_PIP_SYNC_EVENT, { detail: { type: 'prefs', payload } }));
  try {
    localStorage.setItem(DRAMA_PIP_PREFS_KEY, JSON.stringify(payload));
  } catch { /* ignore */ }
}

/** 监听另一窗口写来的同步（独立窗口 / 主窗体互相同步音量、倍速、弹幕、画质）。 */
export function onPipSyncFromOtherWindow(
  onVolume: (v: { volume: number; muted: boolean }) => void,
  onPrefs: (p: Omit<PipPrefsPayload, 'sourceId'>) => void,
): () => void {
  const applyVolume = (payload: unknown) => {
    if (!payload || typeof payload !== 'object') return;
    const p = payload as PipVolumePayload;
    if (p.sourceId === sourceId) return;
    onVolume({ volume: p.volume, muted: p.muted });
  };
  const applyPrefs = (payload: unknown) => {
    if (!payload || typeof payload !== 'object') return;
    const p = payload as PipPrefsPayload;
    if (p.sourceId === sourceId) return;
    onPrefs({ rate: p.rate, danmakuOn: p.danmakuOn, quality: p.quality });
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === DRAMA_PIP_VOLUME_KEY && event.newValue) {
      try { applyVolume(JSON.parse(event.newValue)); } catch { /* ignore */ }
    }
    if (event.key === DRAMA_PIP_PREFS_KEY && event.newValue) {
      try { applyPrefs(JSON.parse(event.newValue)); } catch { /* ignore */ }
    }
  };
  const onEvent = (event: Event) => {
    const detail = (event as CustomEvent<{ type?: string; payload?: unknown }>).detail;
    if (!detail || typeof detail !== 'object') return;
    if (detail.type === 'volume') applyVolume(detail.payload);
    if (detail.type === 'prefs') applyPrefs(detail.payload);
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(DRAMA_PIP_SYNC_EVENT, onEvent);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(DRAMA_PIP_SYNC_EVENT, onEvent);
  };
}
