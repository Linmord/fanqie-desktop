import { create } from 'zustand';
import {
  readDramaPlayerPrefs,
  updateStoredPlayerPrefs,
} from '@/services/playbackPrefs';
import {
  nextVolumeStamp,
  parseVolumeEnvelope,
  shouldApplyVolumeEnvelope,
  type PipVolumeEnvelope,
} from '@/services/dramaPipLogic';
import {
  clampVolumePercent,
  playerVolumePercent,
  setPlayerVolumePercent,
  syncPlayerVolumeFromElement,
  togglePlayerMuted,
  volumeStateFromStored,
  type PlayerVolumeState,
} from '@/services/playerVolumeLogic';
import { useAccount } from '@/stores/account';

const VOLUME_KEY = 'fanqie.audio.volume.v1';

/** 本窗口 id：音量的「单一事实源」是这里，只有本窗口发起的改动才允许广播出去。 */
export const LOCAL_VOLUME_ORIGIN = `w-${Math.random().toString(36).slice(2, 10)}`;
/** 从外部（开窗参数 / 另一窗口）灌进来的基线值：应用但不广播，避免回声。 */
export const REMOTE_VOLUME_ORIGIN = 'remote';

function readInitialVolume(): PlayerVolumeState {
  const prefs = readDramaPlayerPrefs();
  return volumeStateFromStored(prefs.volume, prefs.muted, prefs.lastAudible);
}

function persistVolume(state: PlayerVolumeState) {
  updateStoredPlayerPrefs({
    volume: state.muted ? 0 : state.volume,
    muted: state.muted,
    lastAudible: state.lastAudible,
  });
  try {
    localStorage.setItem(VOLUME_KEY, JSON.stringify({
      volume: state.muted ? 0 : state.volume,
      muted: state.muted,
      lastAudible: state.lastAudible,
    }));
  } catch {
    /* 本地存储不可用时仍由 app-state 保存账号音量 */
  }
}

interface PlayerVolumeStore extends PlayerVolumeState {
  /** 当前值是谁发起的：LOCAL_VOLUME_ORIGIN 才向外广播 */
  origin: string;
  /** 单调序号：跨窗口去重、丢弃乱序陈旧值 */
  stamp: number;
  percent: () => number;
  setPercent: (percent: number) => void;
  toggleMute: () => void;
  syncFromElement: (volume: number, muted: boolean) => void;
  /** 应用另一窗口/开窗参数带来的音量（不广播，不回写对方） */
  applyRemoteVolume: (envelope: PipVolumeEnvelope) => boolean;
}

export const usePlayerVolume = create<PlayerVolumeStore>((set, get) => {
  const initial = readInitialVolume();
  const apply = (next: PlayerVolumeState) => {
    const current = get();
    const origin = LOCAL_VOLUME_ORIGIN;
    const stamp = nextVolumeStamp(current.stamp);
    if (
      Math.abs(current.volume - next.volume) < 0.0001
      && current.muted === next.muted
      && Math.abs(current.lastAudible - next.lastAudible) < 0.0001
    ) {
      // 值没变就不用惊动订阅者，但仍要认领发起方，避免后续被当成回声
      if (current.origin !== origin) set({ origin, stamp });
      return false;
    }
    set({ ...next, origin, stamp });
    persistVolume(next);
    return true;
  };
  return {
    ...initial,
    origin: LOCAL_VOLUME_ORIGIN,
    stamp: nextVolumeStamp(0),
    percent: () => playerVolumePercent(get()),
    setPercent: (percent) => apply(setPlayerVolumePercent(get(), clampVolumePercent(percent))),
    toggleMute: () => apply(togglePlayerMuted(get())),
    syncFromElement: (volume, muted) => apply(syncPlayerVolumeFromElement(get(), volume, muted)),
    applyRemoteVolume: (raw) => {
      const envelope = parseVolumeEnvelope(raw);
      if (!envelope) return false;
      const current = get();
      if (!shouldApplyVolumeEnvelope(envelope, current, LOCAL_VOLUME_ORIGIN)) return false;
      const next: PlayerVolumeState = {
        volume: envelope.volume,
        muted: envelope.muted,
        lastAudible: envelope.lastAudible,
      };
      // 认领远端 origin + stamp：订阅者据此判断「不是自己发起的」→ 不再回写，回声链到此为止。
      set({ ...next, origin: envelope.origin, stamp: envelope.stamp });
      persistVolume(next);
      return true;
    },
  };
});

/** 打开画中画/页内浮窗时把主播放器的当前音量（含静音态）灌进新链路，先对齐再同步。 */
export function applyBootVolume(state: { volume: number; muted: boolean; lastAudible?: number }) {
  const envelope: PipVolumeEnvelope = {
    volume: state.volume,
    muted: state.muted,
    lastAudible: state.lastAudible ?? state.volume,
    origin: REMOTE_VOLUME_ORIGIN,
    stamp: nextVolumeStamp(usePlayerVolume.getState().stamp),
  };
  usePlayerVolume.getState().applyRemoteVolume(envelope);
}

/**
 * 兼容旧调用点：把另一窗口的音量当远端值应用。
 * 新代码请直接用 `applyRemoteVolume(envelope)`（带 origin/stamp，可防回声）。
 */
export function hydratePlayerVolumeFromOtherWindow(volume: number, muted: boolean) {
  applyBootVolume({ volume, muted });
}

export function hydratePlayerVolume() {
  const prefs = readDramaPlayerPrefs();
  const next = volumeStateFromStored(prefs.volume, prefs.muted, prefs.lastAudible);
  usePlayerVolume.setState(next);
}

useAccount.subscribe((state, previous) => {
  if (state.currentAccountId !== previous.currentAccountId) hydratePlayerVolume();
});
