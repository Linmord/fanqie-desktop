import { create } from 'zustand';
import { patchAppState, readAppState } from '@/services/appState';
import {
  clampVolumePercent,
  playerVolumePercent,
  setPlayerVolumePercent,
  syncPlayerVolumeFromElement,
  togglePlayerMuted,
  volumeStateFromStored,
  type PlayerVolumeState,
} from '@/services/playerVolumeLogic';

const VOLUME_KEY = 'fanqie.audio.volume.v1';
const PLAYER_PREFS_KEY = 'fanqie.drama.player-prefs.v1';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function readJson(key: string): Record<string, unknown> | null {
  try {
    return asRecord(JSON.parse(localStorage.getItem(key) || 'null'));
  } catch {
    return null;
  }
}

function readInitialVolume(): PlayerVolumeState {
  const own = readJson(VOLUME_KEY);
  if (own) return volumeStateFromStored(own.volume, own.muted, own.lastAudible);
  const prefs = asRecord(readAppState().playerPrefs) || readJson(PLAYER_PREFS_KEY);
  if (prefs && 'volume' in prefs) return volumeStateFromStored(prefs.volume);
  return volumeStateFromStored(1);
}

function persistVolume(state: PlayerVolumeState) {
  const persisted = {
    volume: state.volume,
    muted: state.muted,
    lastAudible: state.lastAudible,
  };
  try {
    localStorage.setItem(VOLUME_KEY, JSON.stringify(persisted));
    const savedPrefs = readJson(PLAYER_PREFS_KEY) || {};
    const appPrefs = asRecord(readAppState().playerPrefs) || {};
    const merged = {
      ...savedPrefs,
      ...appPrefs,
      volume: state.muted ? 0 : state.volume,
    };
    localStorage.setItem(PLAYER_PREFS_KEY, JSON.stringify(merged));
    void patchAppState({ playerPrefs: merged });
  } catch {
    /* 本地存储不可用时仍保留本次会话内的全局音量 */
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

export function hydratePlayerVolume() {
  const prefs = asRecord(readAppState().playerPrefs);
  if (!prefs || !('volume' in prefs)) return;
  const next = volumeStateFromStored(prefs.volume);
  usePlayerVolume.setState(next);
}
