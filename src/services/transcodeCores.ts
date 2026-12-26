/**
 * VVC (bvc2) WASM 转码核心数设置与纯逻辑。
 *
 * 纯函数模块：不依赖浏览器/Node 全局（只在未传入 navigator 时才读取 globalThis.navigator），
 * 可被前端、worker 测试与 node:test 直接导入。
 */

export type TranscodeCorePreference = 'auto' | '2' | '4' | '8';

export interface TranscodeCoreOption {
  value: TranscodeCorePreference;
  label: string;
}

export const TRANSCODE_CORE_STORAGE_KEY = 'dramaTranscodeCores';

export const TRANSCODE_CORE_OPTIONS: readonly TranscodeCoreOption[] = [
  { value: 'auto', label: '自动（推荐）' },
  { value: '2', label: '节能 · 2 核' },
  { value: '4', label: '均衡 · 4 核' },
  { value: '8', label: '性能 · 8 核' },
];

/** 自动档 OOM 时最多自动降档重试一次。 */
export const MAX_TRANSCODE_OOM_RETRIES = 1;

export interface TranscodeHardwareSnapshot {
  /** 真实/保守估算的逻辑核数（未知时按 4 核处理）。 */
  logicalCores: number;
  /** navigator.deviceMemory 报告值（Chromium 上限为 8，>=8 只代表 ≥8GB）；未知为 null。 */
  deviceMemoryGb: number | null;
  /** 浏览器实际报告的 hardwareConcurrency；未知为 null。 */
  reportedHardwareConcurrency: number | null;
}

export interface TranscodeThreadPlan {
  decode: number;
  encode: number;
}

export interface TranscodeJobPlan {
  preference: TranscodeCorePreference;
  isAuto: boolean;
  logicalCores: number;
  deviceMemoryGb: number | null;
  /** 档位/自动规则的目标核数（手动档未与本机核数取 min 前）。 */
  targetCores: number;
  /** 实际生效核数，绝不超过本机真实逻辑核数。 */
  effectiveCores: number;
  decode: number;
  encode: number;
}

export function normalizeTranscodeCorePreference(raw: unknown): TranscodeCorePreference {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const text = String(Math.floor(raw));
    if (text === '2' || text === '4' || text === '8') return text;
    return 'auto';
  }
  if (typeof raw === 'string') {
    const text = raw.trim().toLowerCase();
    if (text === '2' || text === '4' || text === '8') return text;
    if (text === 'eco') return '2';
    if (text === 'balanced') return '4';
    if (text === 'performance') return '8';
  }
  return 'auto';
}

export function normalizeLogicalCores(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 4;
  return Math.max(1, Math.floor(n));
}

export function normalizeDeviceMemory(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

export function readTranscodeHardware(
  nav?: { hardwareConcurrency?: unknown; deviceMemory?: unknown } | null,
): TranscodeHardwareSnapshot {
  const source = nav === undefined
    ? (typeof navigator !== 'undefined'
      ? navigator as unknown as { hardwareConcurrency?: unknown; deviceMemory?: unknown }
      : null)
    : nav;
  const rawCores = Number(source?.hardwareConcurrency);
  const reported = Number.isFinite(rawCores) && rawCores > 0 ? Math.floor(rawCores) : null;
  return {
    logicalCores: normalizeLogicalCores(reported),
    deviceMemoryGb: normalizeDeviceMemory(source?.deviceMemory),
    reportedHardwareConcurrency: reported,
  };
}

/**
 * 自动档规则（绝不超过真实逻辑核数）：
 * - deviceMemory <= 4 或 hardwareConcurrency <= 4 → 2 核
 * - deviceMemory 已知且 >= 8 时：>=12 核 → 8 核；10-11 核 → 6 核；其余 → 4 核
 * - deviceMemory 未知时按核数：>=10 核 → 6 核；<=4 核 → 2 核；其余 → 4 核
 * - 结果再与本机逻辑核数取 min（1 核机器生效 1 核）
 */
export function resolveAutoCoreTarget(hardwareConcurrency: unknown, deviceMemory: unknown): number {
  const logical = normalizeLogicalCores(hardwareConcurrency);
  const memory = normalizeDeviceMemory(deviceMemory);
  let target: number;
  if (memory !== null) {
    if (memory <= 4 || logical <= 4) target = 2;
    else if (logical >= 12 && memory >= 8) target = 8;
    else if (logical >= 10 && memory >= 8) target = 6;
    else target = 4;
  } else if (logical <= 4) {
    target = 2;
  } else if (logical >= 10) {
    target = 6;
  } else {
    target = 4;
  }
  return Math.max(1, Math.min(target, logical));
}

export function resolveTranscodeCores(
  preference: unknown,
  hardwareConcurrency?: unknown,
  deviceMemory?: unknown,
): number {
  return resolveTranscodeJobPlan(preference, hardwareConcurrency, deviceMemory).effectiveCores;
}

/** 沿用 worker threadPlan 的分配公式：2→1+1、4→2+2、6→3+3、8→4+4（1 核时仍为 1+1）。 */
export function transcodeThreadPlan(coresInput: unknown): TranscodeThreadPlan {
  const cores = Math.max(2, Math.min(16, normalizeLogicalCores(coresInput)));
  const decode = Math.max(1, Math.min(cores - 1, Math.round((cores * 7) / 16)));
  const encode = Math.max(1, cores - decode);
  return { decode, encode };
}

export function resolveTranscodeJobPlan(
  preferenceInput: unknown,
  hardwareConcurrency?: unknown,
  deviceMemory?: unknown,
): TranscodeJobPlan {
  const preference = normalizeTranscodeCorePreference(preferenceInput);
  const hardware = readTranscodeHardware({ hardwareConcurrency, deviceMemory });
  const logical = hardware.logicalCores;
  const isAuto = preference === 'auto';
  const targetCores = isAuto
    ? resolveAutoCoreTarget(hardware.reportedHardwareConcurrency ?? logical, hardware.deviceMemoryGb)
    : Math.max(2, Number(preference));
  const effectiveCores = isAuto
    ? targetCores
    : Math.max(1, Math.min(targetCores, logical));
  const threads = transcodeThreadPlan(effectiveCores);
  return {
    preference,
    isAuto,
    logicalCores: logical,
    deviceMemoryGb: hardware.deviceMemoryGb,
    targetCores,
    effectiveCores,
    decode: threads.decode,
    encode: threads.encode,
  };
}

/** 自动档 OOM 时返回降档后的核数（直接降到 2 核，1 核机器为 1 核）；手动档/已到 2 核返回 null。 */
export function resolveOomFallbackCores(
  plan: Pick<TranscodeJobPlan, 'preference' | 'isAuto' | 'effectiveCores' | 'logicalCores'>,
): number | null {
  if (!plan.isAuto || plan.preference !== 'auto') return null;
  if (plan.effectiveCores <= 2) return null;
  return Math.max(1, Math.min(2, plan.logicalCores));
}

export function isTranscodeOutOfMemoryError(error: unknown): boolean {
  let text = '';
  if (typeof error === 'string') {
    text = error;
  } else if (error instanceof Error) {
    text = error.message;
  } else if (error && typeof error === 'object' && 'message' in error) {
    text = String((error as { message?: unknown }).message || '');
  } else if (error !== undefined && error !== null) {
    text = String(error);
  }
  if (!text) return false;
  if (/内存不足|out of memory|\bENOMEM\b/i.test(text)) return true;
  // 已知完整前缀（worker 的 transcodeErrorMessage 生成）直接判定，避免依赖上下文关键字
  if (/^WASM\s+(?:流式)?转码失败：设备内存不足，无法转码该 1080p VVC 分集 \(-?(?:48|542398533)\)/.test(text)) return true;
  // 兜底：OOM 错误码必须出现在转码 / WASM / 内存上下文中，普通 (48) 错误不误判
  if (!/\(-?(?:48|542398533)\)/.test(text)) return false;
  return /转码|WASM|bvc2|ffmpeg|ENOMEM|out of memory|outofmemory/i.test(text);
}

export function formatTranscodeOomError(plan: Pick<TranscodeJobPlan, 'preference' | 'effectiveCores'>): string {
  if (plan.preference === 'auto') {
    return '设备内存不足，无法转码该 1080p VVC 分集，可在设置中选节能档或下载较低清晰度';
  }
  return `设备内存不足，无法转码该 1080p VVC 分集（当前为手动 ${plan.effectiveCores} 核档位），请在设置中改为自动或节能档，或下载较低清晰度`;
}

export function formatTranscodeMemory(deviceMemoryGb: number | null): string {
  if (deviceMemoryGb === null) return '内存未知';
  if (deviceMemoryGb >= 8) return '内存 ≥8 GB';
  return `内存约 ${deviceMemoryGb} GB`;
}
