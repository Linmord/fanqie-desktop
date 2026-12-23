export interface PlayerVolumeState {
  volume: number;
  muted: boolean;
  lastAudible: number;
}

export function clampPlayerVolume(value: number, fallback = 1): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(1, Math.max(0, value));
}

export function clampVolumePercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value)));
}

export function volumeStateFromStored(
  volume: unknown,
  muted?: unknown,
  lastAudible?: unknown,
): PlayerVolumeState {
  const rawVolume = typeof volume === 'number' ? clampPlayerVolume(volume, 1) : 1;
  const rawLast = typeof lastAudible === 'number' ? clampPlayerVolume(lastAudible, 1) : 0;
  const silent = muted === true || rawVolume <= 0;
  // 静音时存的是 volume=0，恢复可听音量要取 lastAudible，否则会跳回 100%
  const audible = rawVolume > 0 ? rawVolume : rawLast > 0 ? rawLast : 1;
  return {
    volume: audible,
    muted: silent,
    lastAudible: audible,
  };
}

export function playerVolumePercent(state: PlayerVolumeState): number {
  return state.muted ? 0 : Math.round(clampPlayerVolume(state.volume, 1) * 100);
}

export function setPlayerVolumePercent(state: PlayerVolumeState, percent: number): PlayerVolumeState {
  const nextPercent = clampVolumePercent(percent);
  if (nextPercent <= 0) return { ...state, muted: true };
  const next = nextPercent / 100;
  return { volume: next, muted: false, lastAudible: next };
}

export function togglePlayerMuted(state: PlayerVolumeState): PlayerVolumeState {
  if (state.muted || state.volume <= 0) {
    const restored = clampPlayerVolume(state.lastAudible, 1) || 1;
    return { volume: restored, muted: false, lastAudible: restored };
  }
  return { ...state, muted: true, lastAudible: clampPlayerVolume(state.volume, 1) };
}

export function syncPlayerVolumeFromElement(
  state: PlayerVolumeState,
  elementVolume: number,
  elementMuted: boolean,
): PlayerVolumeState {
  if (elementMuted) return { ...state, muted: true };
  const volume = clampPlayerVolume(elementVolume, 1);
  if (volume <= 0) return { ...state, muted: true };
  if (!state.muted && Math.abs(state.volume - volume) < 0.001) return state;
  return { volume, muted: false, lastAudible: volume };
}
