export interface AutoReadState {
  elapsedMs: number;
  durationMs: number;
}

export interface AutoReadAdvance {
  state: AutoReadState;
  completed: boolean;
}

export interface AutoReadPauseSources {
  chrome: boolean;
  settings: boolean;
  toc: boolean;
  cache: boolean;
  comment: boolean;
  search: boolean;
  chapterPreview: boolean;
  audioMenu: boolean;
  contextMenu: boolean;
  domOverlay: boolean;
}

const clampProgress = (value: number) => Math.min(1, Math.max(0, value));

export function clampAutoReadDuration(value: number): number {
  return Number.isFinite(value) ? Math.max(200, value) : 3000;
}

export function createAutoReadState(durationMs: number): AutoReadState {
  return { elapsedMs: 0, durationMs: clampAutoReadDuration(durationMs) };
}

export function resetAutoRead(state: AutoReadState): AutoReadState {
  return { ...state, elapsedMs: 0 };
}

export function resizeAutoReadDuration(state: AutoReadState, durationMs: number): AutoReadState {
  const duration = clampAutoReadDuration(durationMs);
  if (duration === state.durationMs) return state;
  const progress = autoReadProgress(state);
  return { elapsedMs: progress * duration, durationMs: duration };
}

export function autoReadProgress(state: AutoReadState): number {
  if (!Number.isFinite(state.elapsedMs) || state.durationMs <= 0) return 0;
  return clampProgress(state.elapsedMs / state.durationMs);
}

export function advanceAutoRead(state: AutoReadState, deltaMs: number): AutoReadAdvance {
  const delta = Number.isFinite(deltaMs) ? Math.max(0, deltaMs) : 0;
  const duration = clampAutoReadDuration(state.durationMs);
  if (delta === 0) return { state, completed: false };
  const total = Math.max(0, state.elapsedMs) + delta;
  if (total < duration) {
    return { state: { elapsedMs: total, durationMs: duration }, completed: false };
  }
  return {
    state: { elapsedMs: total % duration, durationMs: duration },
    completed: true,
  };
}

/** 进度从右向左推进：0 在最右端，1 到最左端翻页点。 */
export function autoProgressOffset(progress: number): string {
  return `${(1 - clampProgress(progress)) * 100}%`;
}

export function autoProgressFill(progress: number): string {
  return `${clampProgress(progress) * 100}%`;
}

export function autoReadPauseReasons(sources: AutoReadPauseSources): string[] {
  return Object.entries(sources)
    .filter(([, open]) => open)
    .map(([name]) => name);
}
