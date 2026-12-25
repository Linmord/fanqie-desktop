import { patchAccountState, readAccountState } from './accountState';
import {
  DRAMA_ORIENTATIONS,
  DRAMA_ORIENTATION_LABEL,
  DRAMA_ORIENTATION_OPTIONS,
  normalizeDramaOrientation,
  type DramaOrientation,
} from './dramaOrientation';

export {
  DRAMA_ORIENTATIONS,
  DRAMA_ORIENTATION_LABEL,
  DRAMA_ORIENTATION_OPTIONS,
};
export type { DramaOrientation };
import {
  normalizeTranscodeCorePreference,
  readTranscodeHardware,
  resolveTranscodeJobPlan,
  TRANSCODE_CORE_STORAGE_KEY,
  type TranscodeCorePreference,
  type TranscodeJobPlan,
} from './transcodeCores';

export const DRAMA_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3];
export const DRAMA_RATIOS = ['contain', 'cover', 'fill'] as const;
export type DramaRatio = (typeof DRAMA_RATIOS)[number];
export const DRAMA_RATIO_LABEL: Record<DramaRatio, string> = {
  contain: '完整显示',
  cover: '裁切铺满',
  fill: '拉伸铺满',
};

export type DramaPlayMode = 'episode' | 'series';

export interface DramaPlayerPrefs {
  rate: number;
  volume: number;
  muted: boolean;
  lastAudible: number;
  ratio: DramaRatio;
  danmakuOn: boolean;
  autoNext: boolean;
  /** 分集播放 / 全剧无缝长片播放；旧版本地数据缺省时为分集 */
  playMode: DramaPlayMode;
  /** 播放方向：auto 按实际视频宽高决定；landscape/portrait 强制布局。缺省/非法为 auto */
  orientation: DramaOrientation;
}

export const DRAMA_QUALITY_OPTIONS = [
  { value: '', label: '自动（最高）' },
  { value: '1080p', label: '1080p' },
  { value: '720p', label: '720p' },
  { value: '540p', label: '540p' },
  { value: '480p', label: '480p' },
  { value: '360p', label: '360p' },
];

const PREFS_KEY = 'playerPrefs';
const QUALITY_KEY = 'dramaQuality';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function normalizeDramaPlayerPrefs(raw: unknown): DramaPlayerPrefs {
  const record = asRecord(raw);
  const rawRate = typeof record?.rate === 'number' && Number.isFinite(record.rate) ? record.rate : 1;
  const rate = Math.min(3, Math.max(0.5, rawRate));
  const rawVolume = typeof record?.volume === 'number' && Number.isFinite(record.volume)
    ? Math.min(1, Math.max(0, record.volume))
    : 1;
  const rawLastAudible = typeof record?.lastAudible === 'number' && Number.isFinite(record.lastAudible)
    ? Math.min(1, Math.max(0, record.lastAudible))
    : 0;
  const muted = typeof record?.muted === 'boolean' ? record.muted : rawVolume <= 0;
  const ratio = DRAMA_RATIOS.includes(record?.ratio as DramaRatio)
    ? record?.ratio as DramaRatio
    : 'contain';
  return {
    rate,
    volume: muted ? 0 : rawVolume,
    muted,
    lastAudible: rawLastAudible > 0 ? rawLastAudible : rawVolume > 0 ? rawVolume : 1,
    ratio,
    danmakuOn: record?.danmakuOn !== false,
    autoNext: record?.autoNext !== false,
    playMode: record?.playMode === 'series' ? 'series' : 'episode',
    orientation: normalizeDramaOrientation(record),
  };
}

export function readDramaPlayerPrefs(): DramaPlayerPrefs {
  return normalizeDramaPlayerPrefs(readAccountState<unknown>(PREFS_KEY, {}));
}

export function updateStoredPlayerPrefs(patch: Record<string, unknown>) {
  const current = asRecord(readAccountState<unknown>(PREFS_KEY, {})) || {};
  patchAccountState({ [PREFS_KEY]: { ...current, ...patch } });
}

export function patchDramaPlayerPrefs(patch: Partial<DramaPlayerPrefs>) {
  updateStoredPlayerPrefs(patch);
}

export function readDramaQualityPreference(): string {
  const saved = readAccountState<unknown>(QUALITY_KEY, undefined);
  return typeof saved === 'string' ? saved : '';
}

export function writeDramaQualityPreference(quality: string) {
  patchAccountState({ [QUALITY_KEY]: quality });
}

export function readDramaTranscodeCorePreference(): TranscodeCorePreference {
  return normalizeTranscodeCorePreference(
    readAccountState<unknown>(TRANSCODE_CORE_STORAGE_KEY, undefined),
  );
}

export function writeDramaTranscodeCorePreference(preference: TranscodeCorePreference) {
  patchAccountState({ [TRANSCODE_CORE_STORAGE_KEY]: normalizeTranscodeCorePreference(preference) });
}

/** 按当前账号设置与本机核数/内存估算解析本次转码生效计划。 */
export function resolveCurrentDramaTranscodePlan(): TranscodeJobPlan {
  const hardware = readTranscodeHardware();
  return resolveTranscodeJobPlan(
    readDramaTranscodeCorePreference(),
    hardware.reportedHardwareConcurrency ?? undefined,
    hardware.deviceMemoryGb ?? undefined,
  );
}
