import { create } from 'zustand';
import {
  readDramaPlayerPrefs,
  updateStoredPlayerPrefs,
} from '@/services/playbackPrefs';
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
  percent: () => number;
  setPercent: (percent: number) => void;
  toggleMute: () => void;
  syncFromElement: (volume: number, muted: boolean) => void;
}

export const usePlayerVolume = create<PlayerVolumeStore>((set, get) => {
  const initial = readInitialVolume();
  const apply = (next: PlayerVolumeState) => {
    const current = get();
    if (
      Math.abs(current.volume - next.volume) < 0.0001
      && current.muted === next.muted
      && Math.abs(current.lastAudible - next.lastAudible) < 0.0001
    ) return;
    set(next);
    persistVolume(next);
  };
  return {
    ...initial,
    percent: () => playerVolumePercent(get()),
    setPercent: (percent) => apply(setPlayerVolumePercent(get(), clampVolumePercent(percent))),
    toggleMute: () => apply(togglePlayerMuted(get())),
    syncFromElement: (volume, muted) => apply(syncPlayerVolumeFromElement(get(), volume, muted)),
  };
});

export function hydratePlayerVolumeFromOtherWindow(volume: number, muted: boolean) {
  const next = volumeStateFromStored(muted ? 0 : volume, muted, volume);
  if (Math.abs(usePlayerVolume.getState().volume - next.volume) < 0.0001
    && usePlayerVolume.getState().muted === next.muted) return;
  usePlayerVolume.setState(next);
  persistVolume(next);
}

export function hydratePlayerVolume() {
  const prefs = readDramaPlayerPrefs();
  const next = volumeStateFromStored(prefs.volume, prefs.muted, prefs.lastAudible);
  usePlayerVolume.setState(next);
}

useAccount.subscribe((state, previous) => {
  if (state.currentAccountId !== previous.currentAccountId) hydratePlayerVolume();
});
