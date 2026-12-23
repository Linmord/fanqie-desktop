/**
 * 音量的跨窗口同步（单一事实源 + 防回声 + 节流合并）。
 *
 * 之前的实现是「每个窗口都盯 store，变了就广播，收到广播再写 store」，
 * 于是 A→B→A→… 互相回写形成回环；payload 里只有 sourceId（排除自己发的），
 * 无法判断「这条是我刚收到的回声」，音量读数就会来回跳。
 *
 * 现在：
 * 1. 只有一个事实源（playerVolume store），且只有 `origin === LOCAL_VOLUME_ORIGIN`
 *    的本地改动才广播；远端灌进来的值只应用、不回写 → 结构上不可能成环；
 * 2. 每条变化带 `stamp` 单调序号，接收端丢弃旧值/乱序值（去重）；
 * 3. 拖动音量时按 60ms 窗口 trailing 合并，只发最新一版，避免高频抖动。
 *
 * 主窗与原生独立窗口各自 `initPipVolumeSync()` 一次（realm 独立，互不冲突）；
 * 文档画中画/页内浮窗与主窗同一 realm，共用同一个 store，天然一致。
 */
import {
  mergeVolumeEnvelope,
  volumeEnvelopeFromState,
  type PipVolumeEnvelope,
} from '@/services/dramaPipLogic';
import { broadcastPipVolume, onPipSyncFromOtherWindow } from '@/stores/dramaPip';
import { LOCAL_VOLUME_ORIGIN, usePlayerVolume } from '@/stores/playerVolume';

const BROADCAST_INTERVAL_MS = 60;

let pending: PipVolumeEnvelope | null = null;
let timer = 0;
let lastSent: { key: string; stamp: number } | null = null;
let lastSentAt = 0;

function envelopeKey(envelope: PipVolumeEnvelope): string {
  return `${envelope.volume.toFixed(4)}|${envelope.muted ? 1 : 0}|${envelope.lastAudible.toFixed(4)}`;
}

function flush() {
  if (timer) {
    window.clearTimeout(timer);
    timer = 0;
  }
  const envelope = pending;
  pending = null;
  if (!envelope) return;
  const key = envelopeKey(envelope);
  if (lastSent && lastSent.key === key) return;
  lastSent = { key, stamp: envelope.stamp };
  lastSentAt = Date.now();
  broadcastPipVolume(envelope);
}

function schedule(envelope: PipVolumeEnvelope) {
  pending = mergeVolumeEnvelope(pending, envelope);
  const now = Date.now();
  const wait = BROADCAST_INTERVAL_MS - (now - lastSentAt);
  if (wait <= 0) {
    flush();
    return;
  }
  if (!timer) timer = window.setTimeout(flush, wait);
}

/** 应用一次外部音量（开窗参数 / 另一窗口广播）：不广播、不回写对方。 */
export function applyPipVolumeFromRemote(envelope: PipVolumeEnvelope): boolean {
  return usePlayerVolume.getState().applyRemoteVolume(envelope);
}

export function initPipVolumeSync(): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const unsubscribe = usePlayerVolume.subscribe((state, previous) => {
    if (state.origin !== LOCAL_VOLUME_ORIGIN) return;
    if (
      Math.abs(state.volume - previous.volume) < 0.0001
      && state.muted === previous.muted
      && Math.abs(state.lastAudible - previous.lastAudible) < 0.0001
    ) return;
    schedule(volumeEnvelopeFromState(state, LOCAL_VOLUME_ORIGIN, state.stamp));
  });
  const stopListening = onPipSyncFromOtherWindow(
    (envelope) => { applyPipVolumeFromRemote(envelope); },
    () => undefined,
  );
  const onPageHide = () => flush();
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('beforeunload', onPageHide);
  return () => {
    flush();
    unsubscribe();
    stopListening();
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('beforeunload', onPageHide);
    if (timer) {
      window.clearTimeout(timer);
      timer = 0;
    }
    pending = null;
  };
}
