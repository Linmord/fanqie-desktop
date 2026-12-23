import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { Popover } from 'antd';
import {
  AppstoreOutlined,
  BookOutlined,
  CaretRightOutlined,
  CheckOutlined,
  DownloadOutlined,
  FullscreenExitOutlined,
  FullscreenOutlined,
  LikeFilled,
  LikeOutlined,
  LoadingOutlined,
  MessageOutlined,
  MobileOutlined,
  PauseOutlined,
  SmileOutlined,
  StarFilled,
  StarOutlined,
  StepBackwardOutlined,
  StepForwardOutlined,
  SwapOutlined,
  UpOutlined,
} from '@ant-design/icons';
import { FALLBACK_EMOJIS, loadEmojiMap } from '@/components/EmojiPicker';
import AudioVolumeControl from '@/components/AudioVolumeControl';
import InlineLoading from '@/components/InlineLoading';
import * as api from '@/services/api';
import {
  DRAMA_RATES, DRAMA_RATIOS, DRAMA_RATIO_LABEL, patchDramaPlayerPrefs, readDramaPlayerPrefs,
} from '@/services/playbackPrefs';
import { dramaPlaybackFormatLabel, pickDramaPlaybackQuality } from '@/services/dramaQuality';
import { nativeHevcPlaybackSupported, type DramaMediaElement } from '@/services/dramaMedia';
import { clampPipRate, defaultPipSize, resizePipFromCorner, type PipCornerRect } from '@/services/dramaPipLogic';
import { broadcastPipPrefs, broadcastPipVolume, onPipSyncFromOtherWindow, useDramaPip } from '@/stores/dramaPip';
import { useAccount } from '@/stores/account';
import { hydratePlayerVolumeFromOtherWindow, usePlayerVolume } from '@/stores/playerVolume';
import type { DramaPlay, DramaResolution } from '@/types';
import { toastError, toastOk } from '@/utils/toast';

const RATES = DRAMA_RATES;
const RATIOS = DRAMA_RATIOS;
const RATIO_LABEL = DRAMA_RATIO_LABEL;
const DANMAKU_TRAVEL_MS = 8000;
const DANMAKU_LANES = 6;
const COMMENT_MAX_LENGTH = 50;

function formatActCount(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const n = Math.max(0, Math.round(value));
  if (n >= 10000) return `${(n / 10000).toFixed(1).replace(/\.0$/, '')}万`;
  return String(n);
}

function PageFullscreenIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="1em"
      height="1em"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="3" y="4.8" width="18" height="14.4" rx="2.4" />
      <path d="M8.2 9.5V7.9h1.6M15.8 9.5V7.9h-1.6M8.2 14.5v1.6h1.6M15.8 14.5v1.6h-1.6" />
    </svg>
  );
}

function PipIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="1em"
      height="1em"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="3" y="4.8" width="18" height="14.4" rx="2.4" />
      <rect x="11.6" y="11.4" width="7.2" height="5.2" rx="1.2" fill="currentColor" stroke="none" />
    </svg>
  );
}

const COMMENT_CSS = `
.drama-comment-row {
  position: relative;
  z-index: 3;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
  margin: 0 0 8px;
  padding: 10px 12px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 16px;
  background: rgba(14, 16, 22, 0.85);
  box-shadow: 0 12px 30px rgba(0, 0, 0, 0.4), inset 0 1px 0 rgba(255, 255, 255, 0.07);
  backdrop-filter: blur(18px) saturate(1.2);
  -webkit-backdrop-filter: blur(18px) saturate(1.2);
  animation: drama-comment-pop 0.22s cubic-bezier(0.22, 0.61, 0.36, 1);
}
.drama-comment-line {
  display: flex;
  align-items: center;
  gap: 10px;
}
.drama-comment-emojis {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(38px, 1fr));
  gap: 4px;
  max-height: 176px;
  overflow-y: auto;
  padding: 2px 2px 4px;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.22) transparent;
}
.drama-comment-emojis::-webkit-scrollbar { width: 4px; }
.drama-comment-emojis::-webkit-scrollbar-track { background: transparent; }
.drama-comment-emojis::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.18); border-radius: 999px; }
.drama-comment-emojis::-webkit-scrollbar-thumb:hover { background: rgba(255, 255, 255, 0.32); }
.drama-comment-emoji-cell {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 38px;
  padding: 0;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: #fff;
  font-size: 20px;
  cursor: pointer;
}
.drama-comment-emoji-cell:hover { background: rgba(255, 255, 255, 0.1); }
.drama-comment-emoji-cell > img { width: 26px; height: 26px; object-fit: contain; pointer-events: none; }
@keyframes drama-comment-pop {
  from { opacity: 0; transform: translateY(8px) scale(0.98); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
.drama-comment-badge {
  position: relative;
  flex: none;
  padding: 0 9px 0 0;
  border: 0;
  background: transparent;
  font: inherit;
  cursor: pointer;
  color: #fff;
  font-size: 17px;
  font-weight: 800;
  line-height: 1.2;
  letter-spacing: 0.02em;
}
.drama-comment-badge.off { opacity: 0.45; }
.drama-comment-badge.off .drama-comment-badge-check { background: rgba(255, 255, 255, 0.3); }
.drama-comment-badge-check {
  position: absolute;
  right: 0;
  bottom: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--accent, #c96442);
  color: #fff;
  font-size: 8px;
  line-height: 1;
}
.drama-comment-inputwrap {
  position: relative;
  flex: 1;
  min-width: 0;
}
.drama-comment-input {
  width: 100%;
  height: 36px;
  padding: 0 42px 0 14px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.08);
  color: #fff;
  font-size: 13px;
  outline: none;
}
.drama-comment-input::placeholder { color: rgba(255, 255, 255, 0.5); }
.drama-comment-input:focus { border-color: color-mix(in srgb, var(--accent, #c96442) 62%, #fff); background: rgba(255, 255, 255, 0.12); }
.drama-comment-row .drama-comment-emoji {
  position: absolute;
  top: 50%;
  right: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1.5px solid rgba(255, 255, 255, 0.75);
  border-radius: 50%;
  background: transparent;
  color: #fff;
  transform: translateY(-50%);
  cursor: pointer;
}
.drama-comment-row .drama-comment-emoji[aria-pressed="true"] { background: rgba(255, 255, 255, 0.16); }
.drama-comment-send {
  flex: none;
  height: 36px;
  padding: 0 18px;
  border: none;
  border-radius: 999px;
  background: var(--accent, #c96442);
  color: #fff;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: opacity 0.14s ease, filter 0.14s ease;
}
.drama-comment-send:hover:not(:disabled) { filter: brightness(1.08); }
.drama-comment-send:disabled {
  background: color-mix(in srgb, var(--accent, #c96442) 32%, transparent);
  color: rgba(255, 255, 255, 0.75);
  cursor: default;
}
@media (prefers-reduced-motion: reduce) {
  .drama-comment-row { animation: none; }
}
`;

type DocumentPictureInPictureApi = {
  requestWindow: (options?: { width?: number; height?: number }) => Promise<Window>;
  window?: Window | null;
};

type PipSession = {
  win: Window;
  portalHost: HTMLElement;
  videoHost: HTMLElement;
  onPageHide: () => void;
  /** 当前 DOM PiP 窗口矩形（CSS 像素），四角拖动按比例缩放时用 */
  rect: PipCornerRect;
  ratio: number;
  /** 四角缩放的起始快照，拖动中不改锚点 */
  dragStart: PipCornerRect | null;
};

type GoPipBridge = {
  goPipResizeFrom?: (corner: 'nw' | 'ne' | 'sw' | 'se') => void;
  goPipIsOpen?: () => unknown;
  goPipCommand?: (payload: string) => void;
};

function getDocumentPictureInPicture(): DocumentPictureInPictureApi | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { documentPictureInPicture?: DocumentPictureInPictureApi }).documentPictureInPicture || null;
}

function goPipBridge(): GoPipBridge {
  return window as unknown as GoPipBridge;
}

function pipRatioOf(data: DramaPlay, portrait: boolean): number {
  if (data.width > 0 && data.height > 0) return data.width / data.height;
  return portrait ? 9 / 16 : 16 / 9;
}

const PIP_CSS = `
html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: #000;
}
body {
  color: #fff;
  font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif;
}
.pip-shell {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: #000;
}
.pip-video-host {
  position: absolute;
  inset: 0;
  background: #000;
}
.pip-video-host video {
  display: block;
  width: 100% !important;
  height: 100% !important;
  max-width: none !important;
  max-height: none !important;
  object-fit: contain !important;
  background: #000;
}
.pip-shell .drama-pip-tools { top: 8px; right: 8px; }
.pip-shell .drama-pip-resize-handle { position: absolute; width: 22px; height: 22px; border: 0; padding: 0; background: transparent; cursor: nwse-resize; z-index: 6; pointer-events: auto; -webkit-app-region: no-drag; }
.pip-shell .drama-pip-resize-handle.nw { top: 0; left: 0; cursor: nwse-resize; }
.pip-shell .drama-pip-resize-handle.ne { top: 0; right: 0; cursor: nesw-resize; }
.pip-shell .drama-pip-resize-handle.sw { bottom: 0; left: 0; cursor: nesw-resize; }
.pip-shell .drama-pip-resize-handle.se { bottom: 0; right: 0; cursor: nwse-resize; }
.pip-shell .drama-pip-resize-handle::after { content: ''; position: absolute; inset: 6px; border-right: 2px solid rgba(255,255,255,.55); border-bottom: 2px solid rgba(255,255,255,.55); border-radius: 0 0 4px 0; }
.pip-shell .drama-pip-resize-handle.nw::after, .pip-shell .drama-pip-resize-handle.ne::after { border-bottom: 0; border-top: 2px solid rgba(255,255,255,.55); }
.pip-shell .drama-pip-resize-handle.nw::after, .pip-shell .drama-pip-resize-handle.sw::after { border-right: 0; border-left: 2px solid rgba(255,255,255,.55); }
.pip-react-host {
  position: absolute;
  inset: 0;
  z-index: 2;
  overflow: hidden;
  pointer-events: none;
}
.pip-react-host .drama-danmaku-layer {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
  contain: layout paint;
}
.pip-react-host .drama-danmaku-item {
  position: absolute;
  top: calc(8% + var(--lane, 0) * 9%);
  left: 100%;
  display: block;
  color: #fff;
  font-size: clamp(13px, 3.6vw, 22px);
  font-weight: 600;
  line-height: 1.35;
  white-space: nowrap;
  text-shadow:
    0 1px 2px rgba(0, 0, 0, 0.95),
    0 0 5px rgba(0, 0, 0, 0.9);
  will-change: transform;
  animation: drama-danmaku-scroll var(--danmaku-duration, 8000ms) linear forwards;
}
.pip-react-host .drama-danmaku-emoji {
  width: auto;
  height: 1.28em;
  margin: 0 1px;
  vertical-align: middle;
  object-fit: contain;
}
.pip-react-host .drama-danmaku-layer.paused .drama-danmaku-item {
  animation-play-state: paused;
}
.pip-react-host .drama-danmaku-empty {
  display: none;
}
@keyframes drama-danmaku-scroll {
  from { transform: translate3d(0, 0, 0); }
  to { transform: translate3d(calc(-100vw - 100%), 0, 0); }
}
.drama-pip-tools {
  position: absolute;
  top: 10px;
  right: 10px;
  z-index: 4;
  display: flex;
  align-items: center;
  gap: 6px;
  pointer-events: auto;
}
.drama-pip-tool-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 34px;
  height: 34px;
  padding: 0 8px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 999px;
  background: rgba(10, 12, 18, 0.58);
  color: rgba(255, 255, 255, 0.72);
  font-family: inherit;
  font-size: 13px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1;
  cursor: pointer;
  opacity: 0.78;
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.32);
  transition: opacity 0.16s ease, background-color 0.16s ease, color 0.16s ease, border-color 0.16s ease;
  -webkit-app-region: no-drag;
}
.drama-pip-tool-btn:hover {
  opacity: 1;
  background: rgba(20, 22, 30, 0.86);
  color: #fff;
}
.drama-pip-tool-btn.on,
.drama-pip-tool-btn.active {
  border-color: color-mix(in srgb, var(--accent, #d97757) 72%, transparent);
  background: color-mix(in srgb, var(--accent, #d97757) 82%, #000);
  color: #fff;
  opacity: 1;
}
.drama-pip-tool-btn:active {
  transform: scale(0.96);
}
.drama-pip-rate-menu {
  position: absolute;
  top: 50px;
  right: 10px;
  z-index: 5;
  display: grid;
  grid-template-columns: repeat(4, 38px);
  gap: 5px;
  padding: 6px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 12px;
  background: rgba(14, 16, 22, 0.92);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.46);
  pointer-events: auto;
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
}
.drama-pip-rate-menu button {
  height: 28px;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 7px;
  background: transparent;
  color: rgba(255, 255, 255, 0.78);
  font-family: inherit;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}
.drama-pip-rate-menu button:hover {
  border-color: rgba(255, 255, 255, 0.26);
  background: rgba(255, 255, 255, 0.08);
  color: #fff;
}
.drama-pip-rate-menu button.active {
  border-color: color-mix(in srgb, var(--accent, #d97757) 72%, transparent);
  background: color-mix(in srgb, var(--accent, #d97757) 24%, transparent);
  color: #fff;
  font-weight: 700;
}
.drama-pip-loading {
  position: absolute;
  inset: 0;
  z-index: 3;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 9px;
  background: rgba(4, 6, 10, 0.52);
  color: rgba(255, 255, 255, 0.9);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.02em;
  pointer-events: none;
  backdrop-filter: blur(2px);
  -webkit-backdrop-filter: blur(2px);
}
.drama-pip-loading i {
  width: 24px;
  height: 24px;
  border: 2px solid rgba(255, 255, 255, 0.22);
  border-top-color: var(--accent, #d97757);
  border-radius: 50%;
  animation: drama-pip-spin 0.8s linear infinite;
}
@keyframes drama-pip-spin {
  to { transform: rotate(360deg); }
}
`

const PIP_CORNER_HANDLES: { corner: 'nw' | 'ne' | 'sw' | 'se'; label: string; title: string }[] = [
  { corner: 'nw', label: '左上角缩放', title: '拖动左上角调整大小' },
  { corner: 'ne', label: '右上角缩放', title: '拖动右上角调整大小' },
  { corner: 'sw', label: '左下角缩放', title: '拖动左下角调整大小' },
  { corner: 'se', label: '右下角缩放', title: '拖动右下角调整大小' },
];

function PipCornerHandles({ onResize }: { onResize: (corner: 'nw' | 'ne' | 'sw' | 'se', e: ReactPointerEvent<HTMLButtonElement>) => void }) {
  return (
    <>
      {PIP_CORNER_HANDLES.map((h) => (
        <button
          key={h.corner}
          type="button"
          className={`drama-pip-resize-handle ${h.corner}`}
          aria-label={h.label}
          title={h.title}
          onPointerDown={(e) => onResize(h.corner, e)}
        />
      ))}
    </>
  );
}

function getPlayerPopupContainer() {
  return (document.fullscreenElement as HTMLElement | null) || document.body;
}

type DanmakuItem = {
  id: string;
  time: number;
  text: string;
  color: string;
};

type ActiveDanmaku = DanmakuItem & {
  key: string;
  lane: number;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function firstText(...values: unknown[]) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

function parseTime(value: unknown): number | null {
  let seconds: number | null = null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    seconds = value;
  } else if (typeof value === 'string') {
    const text = value.trim();
    const clock = text.match(/^(\d+):(\d{1,2})(?:\.(\d+))?$/);
    if (clock) {
      seconds = Number(clock[1]) * 60 + Number(clock[2]) + Number(`0.${clock[3] || 0}`);
    } else {
      const parsed = Number(text.replace(',', '.'));
      if (Number.isFinite(parsed)) seconds = parsed;
    }
  }
  if (seconds == null || seconds < 0) return null;
  // 后端若把毫秒当时间传，短剧的单集时长不会超过一万秒，按毫秒归一。
  return seconds > 10000 ? seconds / 1000 : seconds;
}

function parseColor(value: unknown) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const hex = Math.trunc(value).toString(16).slice(-6).padStart(6, '0');
    return `#${hex}`;
  }
  if (typeof value === 'string') {
    const text = value.trim();
    if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(text)) return text;
    if (/^[0-9a-f]{6}$/i.test(text)) return `#${text}`;
    if (/^(0x)?\d+$/i.test(text)) {
      const numeric = Number(text.replace(/^0x/i, '0x'));
      if (Number.isFinite(numeric) && numeric >= 0) {
        return `#${Math.trunc(numeric).toString(16).slice(-6).padStart(6, '0')}`;
      }
    }
  }
  return '#fff';
}

function normalizeDanmaku(raw: unknown): DanmakuItem[] {
  if (!Array.isArray(raw)) return [];
  const items: DanmakuItem[] = [];
  raw.forEach((value, index) => {
    const tuple = Array.isArray(value) ? value : null;
    const item = tuple ? null : asRecord(value);
    const time = parseTime(
      tuple
        ? tuple[0]
        : item?.time ?? item?.t ?? item?.showTime ?? item?.show_time ?? item?.progress
          ?? item?.offset ?? item?.start ?? item?.startTime ?? item?.start_time ?? item?.timestamp,
    );
    const text = firstText(
      tuple
        ? tuple[1]
        : item?.text ?? item?.content ?? item?.message ?? item?.msg ?? item?.body ?? item?.danmaku,
    ).replace(/\s+/g, ' ').trim();
    if (time == null || !text) return;
    const id = tuple
      ? `${time}-${index}-${text}`
      : firstText(item?.id, item?.danmakuId, item?.danmaku_id) || `${time}-${index}-${text}`;
    items.push({
      id,
      time,
      text,
      color: parseColor(tuple ? tuple[2] : item?.color ?? item?.fontColor ?? item?.font_color),
    });
  });
  const sorted = items.sort((a, b) => a.time - b.time);
  const seenIds = new Set<string>();
  const kept: DanmakuItem[] = [];
  for (const item of sorted) {
    if (seenIds.has(item.id)) continue;
    const nearDuplicate = kept.some((one) => (
      one.text === item.text
      && Math.abs(one.time - item.time) <= 1.8
    ));
    if (nearDuplicate) continue;
    seenIds.add(item.id);
    kept.push(item);
  }
  return kept;
}

/** 弹幕正文里的 [笑哭] 这类 token 换成表情图；认不出来的原样保留 */
function DanmakuText({ text, emojis }: { text: string; emojis: Record<string, string> }) {
  if (!text.includes('[')) return <>{text}</>;
  return (
    <>
      {text.split(/(\[[^[\]]{1,8}\])/).map((part, i) => {
        const face = emojis[part];
        if (!face) return part;
        const isImage = /^(https?:)?\/\//i.test(face) || face.startsWith('/') || face.startsWith('data:');
        return isImage
          ? <img key={i} className="drama-danmaku-emoji" src={face} referrerPolicy="no-referrer" alt={part} title={part} />
          : <span key={i}>{face}</span>;
      })}
    </>
  );
}

function DanmakuLayer({
  videoRef,
  videoId,
  items,
  loading,
  error,
  enabled,
  emojis,
  self,
}: {
  videoRef: React.RefObject<DramaMediaElement | null>;
  videoId: string;
  items: DanmakuItem[];
  loading: boolean;
  error: boolean;
  enabled: boolean;
  emojis: Record<string, string>;
  /** 自己刚发的一条：不等下一次拉取，立刻上屏 */
  self: { key: number; text: string } | null;
}) {
  const [active, setActive] = useState<ActiveDanmaku[]>([]);
  const [playing, setPlaying] = useState(false);
  // 顶部提示只短暂出现：空列表每集只提一次，加载/失败各自 3 秒后退场
  const [hint, setHint] = useState('');
  const emptyHintShown = useRef(false);
  const lastTime = useRef(0);
  const lane = useRef(0);
  const seq = useRef(0);
  const recentText = useRef(new Map<string, number>());

  // 换集后允许再提示一次「暂无弹幕」
  useEffect(() => {
    emptyHintShown.current = false;
    setHint('');
  }, [videoId]);

  // 自己发的弹幕直接塞进当前这一屏，不参与「按时间轴扫描」那套
  useEffect(() => {
    if (!self || !enabled) return;
    setActive((list) => [
      ...list,
      {
        id: `self-${self.key}`,
        time: videoRef.current?.currentTime ?? 0,
        text: self.text,
        color: '#fff',
        key: `self-${self.key}-${seq.current++}`,
        lane: lane.current++ % DANMAKU_LANES,
      },
    ]);
  }, [self, enabled, videoRef]);

  useEffect(() => {
    if (!enabled) {
      setActive([]);
      setPlaying(false);
      return;
    }
    const el = videoRef.current;
    if (!el) return;

    let raf = 0;
    setActive([]);
    recentText.current.clear();
    setPlaying(!el.paused);
    lastTime.current = el.currentTime > 0 ? el.currentTime - 0.25 : -0.001;

    const add = (item: DanmakuItem) => {
      const now = videoRef.current?.currentTime ?? item.time;
      const previous = recentText.current.get(item.text);
      if (previous != null && Math.abs(now - previous) <= 2.2) return;
      recentText.current.set(item.text, now);
      if (recentText.current.size > 120) {
        for (const [text, at] of recentText.current) {
          if (now - at > 12) recentText.current.delete(text);
        }
      }
      const key = `${item.id}-${seq.current++}`;
      const next: ActiveDanmaku = {
        ...item,
        key,
        lane: lane.current++ % DANMAKU_LANES,
      };
      setActive((list) => [...list, next]);
    };

    const tick = () => {
      const now = el.currentTime;
      const from = lastTime.current;
      if (now < from - 0.25) {
        setActive([]);
      } else if (now - from < 1.5) {
        const upper = now + 0.08;
        for (const item of items) {
          if (item.time > from && item.time <= upper) add(item);
        }
      }
      lastTime.current = now;
      raf = requestAnimationFrame(tick);
    };

    const stop = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    };
    const start = () => {
      stop();
      raf = requestAnimationFrame(tick);
    };
    const onPlay = () => {
      setPlaying(true);
      start();
    };
    const onPause = () => {
      setPlaying(false);
      stop();
    };
    const onSeeking = () => {
      stop();
      setActive([]);
      recentText.current.clear();
      lastTime.current = Math.max(-0.001, el.currentTime - 0.25);
    };
    const onSeeked = () => {
      setActive([]);
      recentText.current.clear();
      lastTime.current = el.currentTime > 0 ? el.currentTime - 0.25 : -0.001;
      if (!el.paused) start();
    };
    const onEnded = () => {
      stop();
      setPlaying(false);
      setActive([]);
    };

    el.addEventListener('play', onPlay);
    el.addEventListener('pause', onPause);
    el.addEventListener('seeking', onSeeking);
    el.addEventListener('seeked', onSeeked);
    el.addEventListener('ended', onEnded);
    if (!el.paused) start();

    return () => {
      stop();
      el.removeEventListener('play', onPlay);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('seeking', onSeeking);
      el.removeEventListener('seeked', onSeeked);
      el.removeEventListener('ended', onEnded);
    };
  }, [enabled, items, videoId, videoRef]);

  const message = loading
    ? '弹幕加载中…'
    : error
      ? '弹幕加载失败'
      : items.length === 0
        ? '暂无弹幕'
        : '';

  useEffect(() => {
    if (!enabled || !message) {
      setHint('');
      return;
    }
    // 空列表是最吵的那条：一集只出现一次，之后不再打扰
    const once = message === '暂无弹幕';
    if (once) {
      if (emptyHintShown.current) return;
      emptyHintShown.current = true;
    }
    setHint(message);
    const timer = window.setTimeout(() => setHint(''), once ? 2500 : 3000);
    return () => window.clearTimeout(timer);
  }, [enabled, message, videoId]);

  if (!enabled) return null;
  const hintTTL = message === '暂无弹幕' ? '2500ms' : '3000ms';

  return (
    <div className={`drama-danmaku-layer${playing ? '' : ' paused'}`} aria-hidden>
      {active.map((item) => (
        <span
          key={item.key}
          className="drama-danmaku-item"
          style={{
            '--lane': item.lane,
            '--danmaku-duration': `${DANMAKU_TRAVEL_MS}ms`,
            color: item.color,
          } as CSSProperties}
          onAnimationEnd={() => setActive((list) => list.filter((one) => one.key !== item.key))}
        >
          <DanmakuText text={item.text} emojis={emojis} />
        </span>
      ))}
      {hint && (
        <span className="drama-danmaku-empty" style={{ '--hint-ttl': hintTTL } as CSSProperties}>
          {hint}
        </span>
      )}
    </div>
  );
}

interface Props {
  videoRef: React.RefObject<DramaMediaElement | null>;
  data: DramaPlay;
  portrait: boolean;
  /** 当前是播放器全屏（铺满播放页 + 窗体全屏） */
  playerFullscreen: boolean;
  /** 当前是页内全屏（只铺满播放页，不切窗体全屏） */
  inPageFullscreen: boolean;
  /** 正在切集/准备新片源：画中画窗口显示加载态，避免看着像卡在最后一帧 */
  busy?: boolean;
  /** 应用内原生画中画是否打开；传了 onTogglePip 时按钮由外层接管 */
  pipActive?: boolean;
  onTogglePip?: () => void;
  /** 倍速 / 弹幕开关变化：主窗体用来同步给原生画中画窗口 */
  onPlaybackPrefsChange?: (patch: { rate?: number; danmakuOn?: boolean }) => void;
  onTogglePlayerFullscreen: () => void;
  onToggleInPageFullscreen: () => void;
  resolutions: DramaResolution[];
  /** 用户选中的标签；空字符串表示自动（最高档） */
  quality: string;
  /** 自动档实际落到的清晰度 */
  effectiveQuality: string;
  cachedQualities?: ReadonlySet<string>;
  autoCached?: boolean;
  onQualityChange: (quality: string) => void;
  qualityLoading?: boolean;
  qualityError?: string;
  onRefreshResolutions?: () => void;
  onTogglePortrait: () => void;
  onSwitch: (videoId: string) => void;
  onPlayingChange?: (playing: boolean) => void;
  /** 外层选集面板打开时钉住控制条，避免自动隐藏 */
  pinned?: boolean;
  /** 桌面竖屏剧场：控制条上方内嵌选集入口，把选集收进播放器里 */
  onOpenEpisodes?: () => void;
  /** 倍速 / 清晰度 / 弹幕发送等面板打开时通知外层，避免全宽样式自动隐藏控制条 */
  onPanelOpenChange?: (open: boolean) => void;
  /** 全屏 / 桌面剧场选集旁的点赞与下载：传了才显示 */
  liked?: boolean;
  likeBusy?: boolean;
  onToggleLike?: () => void;
  onOpenComments?: () => void;
  downloading?: boolean;
  onDownload?: () => void;
  favorite?: boolean;
  favoriteBusy?: boolean;
  onToggleFavorite?: () => void;
  likeCount?: number;
  commentCount?: number | null;
  /** 播放器里选集胶囊上方的原著入口；只展示书名，不带章节号 */
  novelTitle?: string;
  onOpenNovel?: () => void;
  /** 全屏时左侧简介栏是否显示；传了回调才显示「简」钮 */
  leftSideVisible?: boolean;
  rightSideVisible?: boolean;
  onToggleLeftSide?: () => void;
  onToggleRightSide?: () => void;
  /** 受控弹幕输入行（窄屏标题上方「弹」钮打开）；不传则用组件内部状态 */
  commentOpen?: boolean;
  onCommentOpenChange?: (open: boolean) => void;
}

/** 自绘播放器控制条：播放/进度、倍速、画面、分辨率、弹幕、音量、竖屏、页内全屏与播放器全屏。 */
export default function DramaControls({
  videoRef,
  data,
  portrait,
  playerFullscreen,
  inPageFullscreen,
  busy = false,
  pipActive: pipActiveProp,
  onTogglePip: onTogglePipProp,
  onPlaybackPrefsChange,
  onTogglePlayerFullscreen,
  onToggleInPageFullscreen,
  resolutions,
  quality,
  effectiveQuality,
  cachedQualities,
  autoCached = false,
  onQualityChange,
  qualityLoading = false,
  qualityError = '',
  onRefreshResolutions,
  onTogglePortrait,
  onSwitch,
  onPlayingChange,
  pinned = false,
  onOpenEpisodes,
  onPanelOpenChange,
  liked = false,
  likeBusy = false,
  onToggleLike,
  onOpenComments,
  downloading = false,
  onDownload,
  favorite = false,
  favoriteBusy = false,
  onToggleFavorite,
  likeCount = 0,
  commentCount = null,
  novelTitle = '',
  onOpenNovel,
  leftSideVisible = false,
  rightSideVisible = false,
  onToggleLeftSide,
  onToggleRightSide,
  commentOpen: commentOpenProp,
  onCommentOpenChange,
}: Props) {
  const [initialPrefs] = useState(readDramaPlayerPrefs);
  const [playing, setPlaying] = useState(false);
  const [cur, setCur] = useState(0);
  const [total, setTotal] = useState(0);
  const [rate, setRate] = useState(initialPrefs.rate);
  const volume = usePlayerVolume((s) => s.volume);
  const muted = usePlayerVolume((s) => s.muted);
  const setVolumePercent = usePlayerVolume((s) => s.setPercent);
  const syncPlayerVolume = usePlayerVolume((s) => s.syncFromElement);
  const [volumeOpen, setVolumeOpen] = useState(false);
  const [rateOpen, setRateOpen] = useState(false);
  const [ratio, setRatio] = useState<(typeof RATIOS)[number]>(initialPrefs.ratio);
  const [ratioOpen, setRatioOpen] = useState(false);
  const [resOpen, setResOpen] = useState(false);
  const [danmakuOn, setDanmakuOn] = useState(initialPrefs.danmakuOn);
  const [danmakuItems, setDanmakuItems] = useState<DanmakuItem[]>([]);
  const [danmakuLoading, setDanmakuLoading] = useState(true);
  const [danmakuError, setDanmakuError] = useState(false);
  // 弹幕正文里的表情码要和评论用同一份表情表，否则只显示 [笑哭] 原文
  const [emojis, setEmojis] = useState<Record<string, string>>({});
  const [controlsVisible, setControlsVisible] = useState(true);

  useEffect(() => {
    onPlayingChange?.(playing);
  }, [playing, onPlayingChange]);
  const [shortcutHint, setShortcutHint] = useState('');
  const { currentAccountId } = useAccount();
  const [commentOpenInner, setCommentOpenInner] = useState(false);
  const commentOpen = commentOpenProp ?? commentOpenInner;
  const setCommentOpen = (v: boolean | ((prev: boolean) => boolean)) => {
    const next = typeof v === 'function' ? v(commentOpen) : v;
    setCommentOpenInner(next);
    onCommentOpenChange?.(next);
  };
  const [commentText, setCommentText] = useState('');
  const [commentSending, setCommentSending] = useState(false);
  const [emojiPanelOpen, setEmojiPanelOpen] = useState(false);
  const [emojiMap, setEmojiMap] = useState<Record<string, string>>(FALLBACK_EMOJIS);
  // 自己刚发的弹幕：加一版 key 触发 DanmakuLayer 立刻上屏
  const [selfDanmaku, setSelfDanmaku] = useState<{ key: number; text: string } | null>(null);
  const commentRow = useRef<HTMLDivElement | null>(null);
  const commentInput = useRef<HTMLInputElement | null>(null);
  const commentBlurTimer = useRef(0);
  const controlsHideTimer = useRef(0);
  const shortcutHintTimer = useRef(0);
  const [pipSupported] = useState(() => (
    !!getDocumentPictureInPicture()
    || typeof (window as unknown as { goPipOpen?: unknown }).goPipOpen === 'function'
  ));
  const [internalPipActive, setInternalPipActive] = useState(false);
  const pipActive = pipActiveProp ?? internalPipActive;
  const [pipPortalHost, setPipPortalHost] = useState<HTMLElement | null>(null);
  const [pipRateOpen, setPipRateOpen] = useState(false);
  const pipSessionRef = useRef<PipSession | null>(null);
  const pipOpeningRef = useRef(false);
  const teardownPip = useCallback((session: PipSession) => {
    if (pipSessionRef.current !== session) return;
    pipSessionRef.current = null;
    session.win.removeEventListener('pagehide', session.onPageHide);
    const controller = videoRef.current;
    const video = controller?.getVideoElement?.() ?? null;
    if (video) video.controls = false;
    controller?.setVideoPresentationHost?.(null);
    setPipPortalHost(null);
    setInternalPipActive(false);
    setPipRateOpen(false);
    try { useDramaPip.getState().exitPip(); } catch { /* ignore */ }
  }, [videoRef]);
  const episodeDuration = Math.max(
    0,
    Math.round(data.episodes.find((episode) => episode.videoId === data.videoId)?.duration ?? 0),
  );

  useEffect(() => {
    setPlaying(false);
    setCur(0);
    setTotal(0);
    setSelfDanmaku(null);
  }, [data.videoId]);

  useEffect(() => {
    const win = pipSessionRef.current?.win;
    if (!win) return;
    try {
      win.document.title = `${data.title || '短剧'} · 第 ${data.index} 集`;
    } catch {
      /* ignore */
    }
  }, [data.title, data.index]);

  useEffect(() => {
    const el = videoRef.current;
    const applyPreferences = () => {
      if (!el) return;
      el.playbackRate = rate;
      if (el.muted !== muted) el.muted = muted;
      if (Math.abs(el.volume - volume) > 0.001) el.volume = volume;
      el.style.objectFit = ratio;
    };
    applyPreferences();
    if (!el) return;
    el.addEventListener('loadedmetadata', applyPreferences);
    el.addEventListener('canplay', applyPreferences);
    return () => {
      el.removeEventListener('loadedmetadata', applyPreferences);
      el.removeEventListener('canplay', applyPreferences);
    };
  }, [data.videoId, muted, rate, ratio, videoRef, volume]);

  useEffect(() => {
    const prefs = readDramaPlayerPrefs();
    setRate(prefs.rate);
    setRatio(prefs.ratio);
    setDanmakuOn(prefs.danmakuOn);
    setRateOpen(false);
    setRatioOpen(false);
    setVolumeOpen(false);
  }, [currentAccountId]);

  // 画中画窗口改了倍速/弹幕后同步回主播放器
  useEffect(() => {
    const onExternalPrefs = (event: Event) => {
      const detail = (event as CustomEvent<{ rate?: number; danmakuOn?: boolean }>).detail;
      if (!detail || typeof detail !== 'object') return;
      if (typeof detail.rate === 'number' && Number.isFinite(detail.rate)) {
        const next = Math.min(3, Math.max(0.5, detail.rate));
        setRate(next);
        patchDramaPlayerPrefs({ rate: next });
        const el = videoRef.current;
        if (el) el.playbackRate = next;
      }
      if (typeof detail.danmakuOn === 'boolean') {
        setDanmakuOn(detail.danmakuOn);
        patchDramaPlayerPrefs({ danmakuOn: detail.danmakuOn });
      }
    };
    window.addEventListener('fanqie:player-prefs', onExternalPrefs);
    return () => window.removeEventListener('fanqie:player-prefs', onExternalPrefs);
  }, [videoRef]);

  useEffect(() => {
    let alive = true;
    void loadEmojiMap(data.seriesId).then((map) => {
      if (alive) setEmojis(map);
    }).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [data.seriesId]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onTime = () => {
      setCur(el.currentTime);
      setTotal(el.duration || 0);
    };
    const onVolume = () => {
      const next = Number.isFinite(el.volume) ? Math.min(1, Math.max(0, el.volume)) : 0;
      syncPlayerVolume(next, el.muted);
    };
    setPlaying(!el.paused);
    setCur(el.currentTime);
    setTotal(el.duration || 0);
    syncPlayerVolume(
      Number.isFinite(el.volume) ? Math.min(1, Math.max(0, el.volume)) : 1,
      el.muted,
    );
    el.addEventListener('play', onPlay);
    el.addEventListener('pause', onPause);
    el.addEventListener('timeupdate', onTime);
    el.addEventListener('durationchange', onTime);
    el.addEventListener('volumechange', onVolume);
    return () => {
      el.removeEventListener('play', onPlay);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('timeupdate', onTime);
      el.removeEventListener('durationchange', onTime);
      el.removeEventListener('volumechange', onVolume);
    };
  }, [videoRef, data.videoId, syncPlayerVolume]);

  const controlsPinned = volumeOpen || rateOpen || ratioOpen || resOpen || commentOpen || pinned;
  const panelsOpen = volumeOpen || rateOpen || ratioOpen || resOpen || commentOpen;

  useEffect(() => {
    onPanelOpenChange?.(panelsOpen);
    return () => {
      if (panelsOpen) onPanelOpenChange?.(false);
    };
  }, [panelsOpen, onPanelOpenChange]);

  useEffect(() => {
    const player = videoRef.current?.parentElement;
    window.clearTimeout(controlsHideTimer.current);
    if (!playing || controlsPinned) {
      setControlsVisible(true);
      return;
    }
    const hideControls = () => setControlsVisible(false);
    const showControls = () => {
      setControlsVisible(true);
      window.clearTimeout(controlsHideTimer.current);
      controlsHideTimer.current = window.setTimeout(hideControls, 2600);
    };
    const onMouseLeave = () => {
      window.clearTimeout(controlsHideTimer.current);
      hideControls();
    };
    showControls();
    player?.addEventListener('mousemove', showControls, { passive: true });
    player?.addEventListener('mouseleave', onMouseLeave);
    player?.addEventListener('touchstart', showControls, { passive: true });
    player?.addEventListener('focusin', showControls);
    window.addEventListener('keydown', showControls);
    window.addEventListener('drama-controls-wake', showControls);
    return () => {
      window.clearTimeout(controlsHideTimer.current);
      player?.removeEventListener('mousemove', showControls);
      player?.removeEventListener('mouseleave', onMouseLeave);
      player?.removeEventListener('touchstart', showControls);
      player?.removeEventListener('focusin', showControls);
      window.removeEventListener('keydown', showControls);
      window.removeEventListener('drama-controls-wake', showControls);
    };
  }, [controlsPinned, playing, videoRef]);

  // 弹幕接口按当前集拉取，归一化后驱动覆盖层。
  useEffect(() => {
    let alive = true;
    setDanmakuItems([]);
    setDanmakuLoading(true);
    setDanmakuError(false);
    api
      .dramaDanmaku(data.videoId, data.seriesId, 0, episodeDuration)
      .then((res) => {
        if (!alive) return;
        setDanmakuItems(normalizeDanmaku(res?.items));
      })
      .catch(() => {
        if (!alive) return;
        setDanmakuItems([]);
        setDanmakuError(true);
      })
      .finally(() => {
        if (alive) setDanmakuLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [data.videoId, data.seriesId, episodeDuration]);

  const togglePlay = () => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) el.play().catch(() => {});
    else el.pause();
  };

  // 原生画中画（DOM PiP / 独立窗口）与主播放器共用同一份偏好：音量走广播，倍速/弹幕/画质走广播。
  useEffect(() => onPipSyncFromOtherWindow(
    (v) => {
      hydratePlayerVolumeFromOtherWindow(v.volume, v.muted);
    },
    (p) => {
      if (typeof p.rate === 'number') {
        const next = clampPipRate(p.rate);
        setRate(next);
        patchDramaPlayerPrefs({ rate: next });
        const el = videoRef.current;
        if (el) el.playbackRate = next;
      }
      if (typeof p.danmakuOn === 'boolean') {
        setDanmakuOn(p.danmakuOn);
        patchDramaPlayerPrefs({ danmakuOn: p.danmakuOn });
      }
      if (typeof p.quality === 'string') {
        onQualityChange(p.quality);
      }
    },
  ), [videoRef]);

  useEffect(() => {
    broadcastPipVolume(volume, muted);
  }, [volume, muted]);

  useEffect(() => () => window.clearTimeout(commentBlurTimer.current), []);

  useEffect(() => () => {
    const session = pipSessionRef.current;
    if (!session) return;
    pipSessionRef.current = null;
    session.win.removeEventListener('pagehide', session.onPageHide);
    try {
      session.win.close();
    } catch {
      /* ignore */
    }
    const controller = videoRef.current;
    const video = controller?.getVideoElement?.() ?? null;
    if (video) video.controls = false;
    controller?.setVideoPresentationHost?.(null);
  }, [videoRef]);

  useEffect(() => {
    if (commentOpen) commentInput.current?.focus();
  }, [commentOpen]);

  useEffect(() => {
    if (!commentOpen) setEmojiPanelOpen(false);
  }, [commentOpen]);

  useEffect(() => {
    if (!emojiPanelOpen) return;
    let alive = true;
    loadEmojiMap(data.seriesId)
      .then((map) => {
        if (alive && Object.keys(map).length) setEmojiMap(map);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [emojiPanelOpen, data.seriesId]);

  const appendEmoji = (token: string) => {
    setCommentText((prev) => `${prev}${token}`.slice(0, COMMENT_MAX_LENGTH));
    commentInput.current?.focus();
  };

  const toggleDanmaku = () => {
    const next = !danmakuOn;
    setDanmakuOn(next);
    patchDramaPlayerPrefs({ danmakuOn: next });
    broadcastPipPrefs({ danmakuOn: next });
    onPlaybackPrefsChange?.({ danmakuOn: next });
  };

  const applyRate = (value: number) => {
    const next = clampPipRate(value);
    setRate(next);
    setRateOpen(false);
    setPipRateOpen(false);
    patchDramaPlayerPrefs({ rate: next });
    broadcastPipPrefs({ rate: next });
    if (videoRef.current) videoRef.current.playbackRate = next;
    onPlaybackPrefsChange?.({ rate: next });
  };

  const togglePip = async () => {
    const existing = pipSessionRef.current;
    if (existing) {
      try {
        existing.win.close();
      } catch {
        /* ignore */
      }
      teardownPip(existing);
      return;
    }
    const dpip = getDocumentPictureInPicture();
    if (!dpip) {
      toastError(new Error('当前环境不支持画中画'));
      return;
    }
    if (pipOpeningRef.current) return;
    const controller = videoRef.current;
    const video = controller?.getVideoElement?.() ?? null;
    if (!video) {
      toastError(new Error('视频尚未就绪'));
      return;
    }
    pipOpeningRef.current = true;
    try {
      const ratio = pipRatioOf(data, portrait);
      const size = defaultPipSize({ viewportWidth: window.innerWidth, viewportHeight: window.innerHeight, ratio });
      const width = size.width;
      const height = size.height;
      const win = await dpip.requestWindow({ width, height });
      const doc = win.document;
      doc.title = `${data.title || '短剧'} · 第 ${data.index} 集`;
      const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#d97757';
      doc.documentElement.style.setProperty('--accent', accent);
      doc.body.innerHTML = '';
      const style = doc.createElement('style');
      style.textContent = PIP_CSS;
      doc.head.appendChild(style);
      const shell = doc.createElement('div');
      shell.className = 'pip-shell';
      const videoHost = doc.createElement('div');
      videoHost.className = 'pip-video-host';
      const portalHost = doc.createElement('div');
      portalHost.className = 'pip-react-host';
      shell.append(videoHost, portalHost);
      doc.body.appendChild(shell);
      const session: PipSession = {
        win,
        portalHost,
        videoHost,
        onPageHide: () => teardownPip(session),
        rect: { left: 0, top: 0, width, height },
        ratio,
        dragStart: null,
      };
      pipSessionRef.current = session;
      win.addEventListener('pagehide', session.onPageHide);
      try {
        useDramaPip.getState().enterNative({
          seriesId: data.seriesId,
          videoId: data.videoId,
          index: data.index,
          title: data.title,
          time: video.currentTime || 0,
          playing: !video.paused,
          rate,
          danmakuOn,
          quality,
          effectiveQuality,
          portrait,
          fullscreen: playerFullscreen,
          inPageFullscreen,
          width: data.width,
          height: data.height,
          episodes: data.episodes.map((e) => ({ videoId: e.videoId, index: e.index, needUnlock: e.needUnlock })),
        });
      } catch { /* ignore */ }
      controller?.setVideoPresentationHost?.(videoHost);
      video.controls = true;
      setPipPortalHost(portalHost);
      setInternalPipActive(true);
      setPipRateOpen(false);
      setRateOpen(false);
    } catch (err) {
      const name = (err as { name?: string })?.name;
      if (name !== 'AbortError' && name !== 'NotAllowedError') toastError(err, '打开画中画失败');
    } finally {
      pipOpeningRef.current = false;
    }
  };

  /** 输入框失焦收起；点表情面板或行内按钮导致的失焦不算离开。 */
  const handleCommentBlur = () => {
    window.clearTimeout(commentBlurTimer.current);
    commentBlurTimer.current = window.setTimeout(() => {
      const active = document.activeElement as HTMLElement | null;
      if (active && (commentRow.current?.contains(active) || active.closest('.ant-popover'))) return;
      if (document.querySelector('.ant-popover:hover')) return;
      setCommentOpen(false);
    }, 150);
  };

  const submitComment = async () => {
    const text = commentText.trim();
    if (!text || commentSending) return;
    setCommentSending(true);
    try {
      const offset = Math.max(0, Math.round((videoRef.current?.currentTime || 0) * 1000));
      await api.dramaDanmakuAdd(data.videoId, data.seriesId, text, offset);
      // 不等下一次拉取：交给 DanmakuLayer 直接上屏
      setSelfDanmaku({ key: Date.now(), text });
      setCommentText('');
      setCommentOpen(false);
      toastOk('弹幕已发送');
    } catch (err) {
      toastError(err, '发送失败');
    } finally {
      setCommentSending(false);
    }
  };

  const seek = (sec: number) => {
    const el = videoRef.current;
    if (!el || !Number.isFinite(sec)) return;
    el.currentTime = Math.min(el.duration || 0, Math.max(0, sec));
  };

  const applyRatio = (next: (typeof RATIOS)[number]) => {
    setRatio(next);
    patchDramaPlayerPrefs({ ratio: next });
    if (videoRef.current) videoRef.current.style.objectFit = next;
    setRatioOpen(false);
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable], .ant-slider, [role="slider"], .ant-popover')) return;
      const modal = document.querySelector('.ant-drawer-open, .ant-modal-wrap, .drama-fs-drawer, .drama-inplayer-eps');
      if (modal) {
        const style = window.getComputedStyle(modal);
        if (style.display !== 'none' && style.visibility !== 'hidden') return;
      }
      const isSpace = event.code === 'Space' || event.key === ' ';
      if (isSpace) {
        if (event.shiftKey || event.repeat || event.isComposing) return;
        const video = videoRef.current;
        if (!video) return;
        event.preventDefault();
        const wasPaused = video.paused;
        togglePlay();
        setShortcutHint(wasPaused ? '继续播放' : '已暂停');
        window.clearTimeout(shortcutHintTimer.current);
        shortcutHintTimer.current = window.setTimeout(() => setShortcutHint(''), 1200);
        return;
      }
      if (event.shiftKey) return;
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      if (controlsPinned || event.isComposing) return;
      const player = videoRef.current?.closest('.drama-player');
      if (!(player instanceof HTMLElement)) return;
      if (!target?.closest('.drama-player') && !player.matches(':hover') && !player.contains(document.activeElement)) return;
      const el = videoRef.current;
      if (!el) return;
      event.preventDefault();
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        const delta = event.key === 'ArrowLeft' ? -5 : 5;
        seek(el.currentTime + delta);
        setShortcutHint(`${delta > 0 ? '+' : ''}${delta} 秒`);
      } else {
        const state = usePlayerVolume.getState();
        const current = state.muted ? 0 : state.volume;
        const delta = event.key === 'ArrowUp' ? 5 : -5;
        const percent = Math.round(current * 100) + delta;
        setVolumePercent(percent);
        setShortcutHint(`音量 ${Math.min(100, Math.max(0, percent))}%`);
      }
      window.clearTimeout(shortcutHintTimer.current);
      shortcutHintTimer.current = window.setTimeout(() => setShortcutHint(''), 1200);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [controlsPinned, muted, videoRef, volume]);

  useEffect(() => () => window.clearTimeout(shortcutHintTimer.current), []);

  const stepEpisode = (dir: number) => {
    const at = data.episodes.findIndex((e) => e.videoId === data.videoId);
    const target = data.episodes[at + dir];
    if (target && !target.needUnlock) onSwitch(target.videoId);
  };

  const clock = (seconds: number) => {
    if (!Number.isFinite(seconds)) return '--:--';
    const m = Math.floor(seconds / 60);
    return `${m}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
  };

  const episodeAt = data.episodes.findIndex((e) => e.videoId === data.videoId);
  const prevEpisode = episodeAt > 0 ? data.episodes[episodeAt - 1] : undefined;
  const nextEpisode = episodeAt >= 0 ? data.episodes[episodeAt + 1] : undefined;
  const autoQuality = resolutions.length
    ? pickDramaPlaybackQuality(resolutions, '') || effectiveQuality
    : effectiveQuality;
  const autoIsCached = resolutions.length ? !!cachedQualities?.has(autoQuality) : autoCached;
  const nativeHevc = nativeHevcPlaybackSupported();
  const autoResolution = resolutions.find((item) => item.label.toLowerCase() === autoQuality.toLowerCase());
  const autoFormat = autoResolution
    ? dramaPlaybackFormatLabel(autoResolution.codec, nativeHevc)
    : '';
  const activeResolution = resolutions.find(
    (item) => item.label.toLowerCase() === effectiveQuality.toLowerCase(),
  );
  const activeFormat = activeResolution
    ? dramaPlaybackFormatLabel(activeResolution.codec, nativeHevc)
    : '';

  return (
    <>
      <DanmakuLayer
        videoRef={videoRef}
        videoId={data.videoId}
        items={danmakuItems}
        loading={danmakuLoading}
        error={danmakuError}
        enabled={danmakuOn}
        emojis={emojis}
        self={selfDanmaku}
      />
      <style>{COMMENT_CSS}</style>
      {shortcutHint && <div className="drama-shortcut-hint" role="status">{shortcutHint}</div>}
      <div
        className={`drama-controls${controlsPinned || controlsVisible ? ' show' : ''}`}
      >
        {onOpenNovel && (
          <button
            type="button"
            className="drama-novel-inplayer"
            title={novelTitle ? `${novelTitle}：看对应的原著章节` : '看对应的原著章节'}
            onClick={(event) => {
              event.stopPropagation();
              onOpenNovel();
            }}
          >
            <BookOutlined />
            <span>{novelTitle ? `原著:《${novelTitle}》` : '原著'}</span>
          </button>
        )}
        {onOpenEpisodes && (
          <div className="drama-controls-top">
            <button
              type="button"
              className="drama-pick-pill"
              title="选集"
              aria-haspopup="dialog"
              onClick={(event) => {
                event.stopPropagation();
                onOpenEpisodes();
              }}
            >
              <AppstoreOutlined />
              <span>选集</span>
              <em>第 {data.index} / {data.episodes.length} 集</em>
              <UpOutlined />
            </button>
            {onToggleLeftSide && (
              <button
                type="button"
                className={`drama-pick-act danmaku side-toggle${leftSideVisible ? ' liked' : ''}`}
                title={leftSideVisible ? '收起简介栏' : '展开简介栏'}
                aria-label={leftSideVisible ? '收起简介栏' : '展开简介栏'}
                aria-pressed={leftSideVisible}
                onClick={onToggleLeftSide}
              >
                简
              </button>
            )}
            {onToggleRightSide && (
              <button
                type="button"
                className={`drama-pick-act danmaku side-toggle${rightSideVisible ? ' liked' : ''}`}
                title={rightSideVisible ? '收起探索栏' : '展开探索栏'}
                aria-label={rightSideVisible ? '收起探索栏' : '展开探索栏'}
                aria-pressed={rightSideVisible}
                onClick={onToggleRightSide}
              >
                探
              </button>
            )}
          </div>
        )}
        <div className="drama-controls-actions" role="group" aria-label="收藏、点赞、评论、下载与弹幕">
          {onToggleFavorite && (
            <button
              type="button"
              className={`drama-act-btn${favorite ? ' fav-on' : ''}`}
              title={favorite ? '取消收藏' : '收藏这部剧'}
              aria-pressed={favorite}
              aria-busy={favoriteBusy}
              disabled={favoriteBusy}
              onClick={(event) => {
                event.stopPropagation();
                onToggleFavorite();
              }}
            >
              {favoriteBusy ? <LoadingOutlined /> : favorite ? <StarFilled /> : <StarOutlined />}
              <span className="drama-act-label">{favoriteBusy ? '保存中' : favorite ? '已收藏' : '收藏'}</span>
            </button>
          )}
          {onToggleLike && (
            <button
              type="button"
              className={`drama-act-btn${liked ? ' liked' : ''}`}
              title={liked ? '取消点赞' : '点赞这一集'}
              aria-pressed={liked}
              disabled={likeBusy}
              onClick={(event) => {
                event.stopPropagation();
                onToggleLike();
              }}
            >
              {likeBusy ? <LoadingOutlined /> : liked ? <LikeFilled /> : <LikeOutlined />}
              <span className="drama-act-label">{likeCount > 0 ? `赞 ${formatActCount(likeCount)}` : '赞'}</span>
            </button>
          )}
          {onOpenComments && (
            <button
              type="button"
              className="drama-act-btn"
              title="查看集评与剧评"
              onClick={(event) => {
                event.stopPropagation();
                onOpenComments();
              }}
            >
              <MessageOutlined />
              <span className="drama-act-label">{commentCount != null ? `评 ${formatActCount(commentCount)}` : '评'}</span>
            </button>
          )}
          {onDownload && (
            <button
              type="button"
              className="drama-act-btn"
              title={downloading ? '下载中' : '下载'}
              disabled={downloading}
              onClick={(event) => {
                event.stopPropagation();
                onDownload();
              }}
            >
              {downloading ? <LoadingOutlined /> : <DownloadOutlined />}
              <span className="drama-act-label">{downloading ? '下载中' : '下载'}</span>
            </button>
          )}
          {onCommentOpenChange && (
            <button
              type="button"
              className={`drama-act-btn drama-act-danmaku${commentOpen ? ' liked' : ''}`}
              title="弹幕"
              aria-label="打开弹幕输入框"
              aria-pressed={commentOpen}
              onClick={(event) => {
                event.stopPropagation();
                setCommentOpen((value) => !value);
              }}
            >
              <span className="drama-act-glyph">弹</span>
            </button>
          )}
        </div>
        <div
          className="drama-controls-progress"
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            seek(((event.clientX - rect.left) / rect.width) * (total || 0));
          }}
        >
          <i style={{ width: total ? `${(cur / total) * 100}%` : '0%' }} />
        </div>
        {commentOpen && (
          <div className="drama-comment-row" ref={commentRow}>
            <div className="drama-comment-line">
              <button
                type="button"
                className={`drama-comment-badge${danmakuOn ? '' : ' off'}`}
                title={danmakuOn ? '关闭弹幕' : '打开弹幕'}
                aria-label={danmakuOn ? '关闭弹幕' : '打开弹幕'}
                aria-pressed={danmakuOn}
                onMouseDown={(event) => event.preventDefault()}
                onClick={toggleDanmaku}
              >
                弹
                <i className="drama-comment-badge-check"><CheckOutlined /></i>
              </button>
              <div className="drama-comment-inputwrap">
                <input
                  ref={commentInput}
                  className="drama-comment-input"
                  maxLength={COMMENT_MAX_LENGTH}
                  placeholder="发条友善的弹幕…"
                  value={commentText}
                  onChange={(event) => setCommentText(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void submitComment();
                    }
                  }}
                  onBlur={handleCommentBlur}
                />
                <button
                  type="button"
                  className="drama-comment-emoji"
                  title="表情"
                  aria-label="插入表情"
                  aria-pressed={emojiPanelOpen}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setEmojiPanelOpen((v) => !v)}
                >
                  <SmileOutlined style={{ fontSize: 16 }} />
                </button>
              </div>
              <button
                type="button"
                className="drama-comment-send"
                disabled={commentSending || !commentText.trim()}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => void submitComment()}
              >
                {commentSending ? '发表中…' : '发表'}
              </button>
            </div>
            {emojiPanelOpen && (
              <div className="drama-comment-emojis">
                {Object.entries(emojiMap).map(([token, value]) => {
                  const isImage = /^(https?:)?\/\//i.test(value) || value.startsWith('/') || value.startsWith('data:');
                  return (
                    <button
                      key={token}
                      type="button"
                      className="drama-comment-emoji-cell"
                      title={token}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => appendEmoji(token)}
                    >
                      {isImage
                        ? <img src={value} alt={token} referrerPolicy="no-referrer" loading="lazy" />
                        : <span>{value}</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
        <div className="drama-controls-bar">
          <button
            className="drama-ctrl drama-ctrl-prev"
            title="上一集"
            aria-label="上一集"
            onClick={() => stepEpisode(-1)}
            disabled={!prevEpisode || prevEpisode.needUnlock}
          >
            <StepBackwardOutlined />
          </button>
          <button className="drama-ctrl drama-play" title={playing ? '暂停' : '播放'} onClick={togglePlay}>
            {playing ? <PauseOutlined /> : <CaretRightOutlined />}
          </button>
          <button
            className="drama-ctrl drama-ctrl-next"
            title="下一集"
            aria-label="下一集"
            onClick={() => stepEpisode(1)}
            disabled={!nextEpisode || nextEpisode.needUnlock}
          >
            <StepForwardOutlined />
          </button>
          <span className="drama-ctrl-time">{clock(cur)} / {clock(total)}</span>
          <div className="drama-ctrl-spacer" />
          <Popover
            title="倍速"
            trigger="click"
            placement="top"
            rootClassName="drama-player-popover"
            getPopupContainer={getPlayerPopupContainer}
            open={rateOpen}
            onOpenChange={setRateOpen}
            content={(
              <div className="drama-rate-pop">
                {RATES.map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={value === rate ? 'active' : ''}
                    onClick={() => {
                      applyRate(value);
                    }}
                  >
                    {value}x
                  </button>
                ))}
              </div>
            )}
          >
            <button className="drama-ctrl drama-ctrl-rate" title={`倍速 ${rate}x`}>
              {rate}x
            </button>
          </Popover>
          <Popover
            title="画面比例"
            trigger="click"
            placement="top"
            rootClassName="drama-player-popover"
            getPopupContainer={getPlayerPopupContainer}
            open={ratioOpen}
            onOpenChange={setRatioOpen}
            content={(
              <div className="drama-res-pop">
                {RATIOS.map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={value === ratio ? 'active' : ''}
                    onClick={() => applyRatio(value)}
                  >
                    <span>{RATIO_LABEL[value]}</span>
                  </button>
                ))}
              </div>
            )}
          >
            <button
              className={`drama-ctrl drama-ctrl-ratio${ratio !== 'contain' ? ' active' : ''}`}
              title={`画面比例：${RATIO_LABEL[ratio]}`}
              aria-label="画面比例"
            >
              <SwapOutlined />
            </button>
          </Popover>
          <Popover
            title="分辨率"
            trigger="click"
            placement="top"
            rootClassName="drama-player-popover"
            getPopupContainer={getPlayerPopupContainer}
            open={resOpen}
            onOpenChange={setResOpen}
            content={(
              <div className="drama-res-pop">
                <button
                  type="button"
                  className={quality ? '' : 'active'}
                  onClick={() => {
                    onQualityChange('');
                    setResOpen(false);
                  }}
                >
                  <span className="drama-res-name">
                    <span>自动</span>
                    {autoFormat && <i className="drama-res-format">{autoFormat}</i>}
                  </span>
                  <span className="drama-res-meta">
                    {autoIsCached && <i className="drama-res-cache">已缓存</i>}
                    <em>
                      {resolutions.length
                        ? `最高 ${autoQuality}`
                        : qualityLoading
                          ? '正在获取…'
                          : '当前片源'}
                    </em>
                  </span>
                </button>
                {resolutions.map((item) => {
                  const size = item.width && item.height ? `${item.width}×${item.height}` : '当前片源';
                  const cached = !!cachedQualities?.has(item.label);
                  const format = dramaPlaybackFormatLabel(item.codec, nativeHevc);
                  return (
                    <button
                      key={item.label}
                      type="button"
                      className={
                        quality && item.label.toLowerCase() === effectiveQuality.toLowerCase()
                          ? 'active'
                          : ''
                      }
                      onClick={() => {
                        onQualityChange(item.label);
                        setResOpen(false);
                      }}
                    >
                      <span className="drama-res-name">
                        <span>{item.label}</span>
                        {format && <i className="drama-res-format">{format}</i>}
                      </span>
                      <span className="drama-res-meta">
                        {cached && <i className="drama-res-cache">已缓存</i>}
                        <em>{size}</em>
                      </span>
                    </button>
                  );
                })}
                {!resolutions.length && (
                  <div className="drama-res-empty">
                    {qualityLoading ? (
                      <InlineLoading inline text="正在获取可选清晰度…" />
                    ) : (
                      <>
                        <p>{qualityError || '当前片源仅提供单一画质，可直接播放'}</p>
                        {qualityError && onRefreshResolutions && (
                          <button
                            type="button"
                            className="drama-res-retry"
                            onClick={onRefreshResolutions}
                          >
                            重新获取
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          >
            <button
              className="drama-ctrl drama-ctrl-text drama-ctrl-quality"
              title={`分辨率：${quality ? effectiveQuality : `自动（${effectiveQuality}）`}${activeFormat ? ` · ${activeFormat}` : ''}`}
            >
              {quality ? effectiveQuality || quality : '自动'}
            </button>
          </Popover>
          <AudioVolumeControl
            placement="top"
            className="drama-volume-control"
            onOpenChange={setVolumeOpen}
            getPopupContainer={getPlayerPopupContainer}
          />
          {pipSupported && (
            <button
              type="button"
              className={`drama-ctrl drama-ctrl-pip${pipActive ? ' active' : ''}`}
              title={pipActive ? '退出画中画' : '画中画'}
              aria-label={pipActive ? '退出画中画' : '画中画'}
              aria-pressed={pipActive}
              onClick={() => {
                if (onTogglePipProp) onTogglePipProp();
                else void togglePip();
              }}
            >
              <PipIcon />
            </button>
          )}
          <button
            className={`drama-ctrl drama-ctrl-portrait${portrait ? ' active' : ''}`}
            title={portrait ? '恢复横屏比例' : '竖屏 9:16'}
            aria-label={portrait ? '恢复横屏比例' : '竖屏 9:16'}
            aria-pressed={portrait}
            onClick={onTogglePortrait}
          >
            <MobileOutlined />
          </button>
          <button
            type="button"
            className={`drama-ctrl drama-ctrl-inpage${inPageFullscreen ? ' active' : ''}`}
            title={inPageFullscreen ? '退出页内全屏' : '页内全屏'}
            aria-label={inPageFullscreen ? '退出页内全屏' : '页内全屏'}
            aria-pressed={inPageFullscreen}
            onClick={onToggleInPageFullscreen}
          >
            <PageFullscreenIcon />
          </button>
          <button
            type="button"
            className={`drama-ctrl drama-ctrl-fullscreen${playerFullscreen ? ' active' : ''}`}
            title={playerFullscreen ? '退出播放器全屏' : '播放器全屏'}
            aria-label={playerFullscreen ? '退出播放器全屏' : '播放器全屏'}
            aria-pressed={playerFullscreen}
            onClick={onTogglePlayerFullscreen}
          >
            {playerFullscreen ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
          </button>
        </div>
      </div>
      {pipPortalHost && createPortal(
        <>
          <DanmakuLayer
            videoRef={videoRef}
            videoId={data.videoId}
            items={danmakuItems}
            loading={danmakuLoading}
            error={danmakuError}
            enabled={danmakuOn}
            emojis={emojis}
            self={selfDanmaku}
          />
          <div className="drama-pip-tools">
            <button
              type="button"
              className="drama-pip-tool-btn drama-pip-play-toggle"
              title={playing ? '暂停' : '播放'}
              aria-label={playing ? '暂停' : '播放'}
              onClick={(event) => { event.stopPropagation(); togglePlay(); }}
            >
              {playing ? <PauseOutlined /> : <CaretRightOutlined />}
            </button>
            <span className="drama-pip-tool-btn drama-pip-quality-label" title={`分辨率 ${effectiveQuality || '自动'}`} style={{ cursor: 'default' }}>
              {quality ? effectiveQuality || quality : effectiveQuality || '自动'}
            </span>
            <AudioVolumeControl placement="top" className="drama-pip-volume" getPopupContainer={() => pipSessionRef.current?.win.document.body ?? document.body} />
            <button
              type="button"
              className={`drama-pip-tool-btn drama-pip-rate-toggle${rate !== 1 ? ' active' : ''}`}
              title={`倍速 ${rate}x`}
              aria-label={`倍速 ${rate}x`}
              aria-expanded={pipRateOpen}
              onClick={(event) => {
                event.stopPropagation();
                setPipRateOpen((value) => !value);
              }}
            >
              {rate}x
            </button>
            <button
              type="button"
              className={`drama-pip-tool-btn drama-pip-dm-toggle${danmakuOn ? ' on' : ''}`}
              title={danmakuOn ? '关闭画中画弹幕' : '打开画中画弹幕'}
              aria-label={danmakuOn ? '关闭画中画弹幕' : '打开画中画弹幕'}
              aria-pressed={danmakuOn}
              onClick={(event) => {
                event.stopPropagation();
                toggleDanmaku();
              }}
            >
              弹
            </button>
          </div>
          {pipRateOpen && (
            <div className="drama-pip-rate-menu" role="group" aria-label="倍速">
              {RATES.map((value) => (
                <button
                  key={value}
                  type="button"
                  className={value === rate ? 'active' : ''}
                  onClick={(event) => {
                    event.stopPropagation();
                    applyRate(value);
                  }}
                >
                  {value}x
                </button>
              ))}
            </div>
          )}
          <PipCornerHandles onResize={(corner, e) => {
            e.stopPropagation();
            e.preventDefault();
            const bridge = goPipBridge();
            if (typeof bridge.goPipResizeFrom === 'function') { bridge.goPipResizeFrom(corner); return; }
            // DOM PiP 没有 Go 桥时，按比例在当前文档内缩放窗口内容宿主（浏览器窗口本身由系统控制，这里只改 portal 容器尺寸兜底）
            const session = pipSessionRef.current;
            if (!session) return;
            const startRect = { ...session.rect };
            const move = (ev: PointerEvent) => {
              const doc = session.win.document;
              const next = resizePipFromCorner({
                corner,
                start: startRect,
                pointer: { x: ev.clientX, y: ev.clientY },
                viewport: { width: session.win.innerWidth || window.innerWidth, height: session.win.innerHeight || window.innerHeight },
                ratio: session.ratio,
              });
              session.rect = next;
              const shell = doc.querySelector('.pip-shell') as HTMLElement | null;
              if (shell) { shell.style.width = `${next.width}px`; shell.style.height = `${next.height}px`; }
            };
            const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
            window.addEventListener('pointermove', move);
            window.addEventListener('pointerup', up);
          }} />
          {busy && (
            <div className="drama-pip-loading" role="status">
              <i />
              <span>正在加载下一集…</span>
            </div>
          )}
        </>,
        pipPortalHost,
      )}
    </>
  );
}

/** 应用内无边框画中画窗口的覆盖层：弹幕、倍速、弹幕开关与窗口拖动/缩放入口。 */
export function DramaPipOverlay({
  resolutions = [],
  quality = '',
  effectiveQuality = '',
  onQualityChange,
  onPlayingReport,
  videoRef,
  data,
  busy = false,
  initialRate,
  initialDanmakuOn,
  onPrefsChange,
}: {
  videoRef: React.RefObject<DramaMediaElement | null>;
  data: DramaPlay;
  busy?: boolean;
  initialRate?: number;
  initialDanmakuOn?: boolean;
  onPrefsChange?: (patch: { rate?: number; danmakuOn?: boolean; quality?: string }) => void;
  resolutions?: DramaResolution[];
  quality?: string;
  effectiveQuality?: string;
  onQualityChange?: (quality: string) => void;
  onPlayingReport?: (playing: boolean, time: number) => void;
}) {
  const [initialPrefs] = useState(readDramaPlayerPrefs);
  const [rate, setRate] = useState(() => (
    typeof initialRate === 'number' && Number.isFinite(initialRate)
      ? Math.min(3, Math.max(0.5, initialRate))
      : initialPrefs.rate
  ));
  const [rateOpen, setRateOpen] = useState(false);
  const [qualityOpen, setQualityOpen] = useState(false);
  const volume = usePlayerVolume((s) => s.volume);
  const muted = usePlayerVolume((s) => s.muted);
  const syncVolumeFromElement = usePlayerVolume((s) => s.syncFromElement);
  const [danmakuOn, setDanmakuOn] = useState(() => (
    typeof initialDanmakuOn === 'boolean' ? initialDanmakuOn : initialPrefs.danmakuOn
  ));
  const [danmakuItems, setDanmakuItems] = useState<DanmakuItem[]>([]);
  const [danmakuLoading, setDanmakuLoading] = useState(true);
  const [danmakuError, setDanmakuError] = useState(false);
  const [emojis, setEmojis] = useState<Record<string, string>>(FALLBACK_EMOJIS);
  const [toolsVisible, setToolsVisible] = useState(true);
  const [playing, setPlaying] = useState(false);
  const hideTimer = useRef(0);
  const rateOpenRef = useRef(false);
  rateOpenRef.current = rateOpen;
  const episodeDuration = Math.max(
    0,
    Math.round(data.episodes.find((episode) => episode.videoId === data.videoId)?.duration ?? 0),
  );

  // 画中画自己的 appState 在窗口打开时可能还是旧值：用主窗体传来的 URL 参数先对齐本地记忆。
  useEffect(() => {
    const patch: { rate?: number; danmakuOn?: boolean } = {};
    if (typeof initialRate === 'number' && Number.isFinite(initialRate)) {
      patch.rate = Math.min(3, Math.max(0.5, initialRate));
    }
    if (typeof initialDanmakuOn === 'boolean') patch.danmakuOn = initialDanmakuOn;
    if (Object.keys(patch).length) patchDramaPlayerPrefs(patch);
  }, [initialRate, initialDanmakuOn]);

  // 独立窗口与主窗体共用 playerVolume：本窗 <video> 的原生音量条改动回写 store，再广播给主窗体。
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return undefined;
    const onVol = () => syncVolumeFromElement(el.volume, el.muted);
    el.addEventListener('volumechange', onVol);
    return () => el.removeEventListener('volumechange', onVol);
  }, [videoRef, data.videoId, syncVolumeFromElement]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.muted !== muted) el.muted = muted;
    if (Math.abs(el.volume - volume) > 0.001) el.volume = volume;
  }, [videoRef, data.videoId, volume, muted]);

  useEffect(() => onPipSyncFromOtherWindow(
    (v) => {
      hydratePlayerVolumeFromOtherWindow(v.volume, v.muted);
    },
    (p) => {
      if (typeof p.rate === 'number') setRate(clampPipRate(p.rate));
      if (typeof p.danmakuOn === 'boolean') setDanmakuOn(p.danmakuOn);
      if (typeof p.quality === 'string' && onQualityChange) onQualityChange(p.quality);
    },
  ), []);

  useEffect(() => { broadcastPipVolume(volume, muted); }, [volume, muted]);

  useEffect(() => {
    const onPrefs = (event: Event) => {
      const detail = (event as CustomEvent<{ rate?: number; danmakuOn?: boolean }>).detail;
      if (!detail || typeof detail !== 'object') return;
      if (typeof detail.rate === 'number' && Number.isFinite(detail.rate)) {
        setRate(Math.min(3, Math.max(0.5, detail.rate)));
      }
      if (typeof detail.danmakuOn === 'boolean') setDanmakuOn(detail.danmakuOn);
    };
    window.addEventListener('fanqie:pip-prefs', onPrefs);
    return () => window.removeEventListener('fanqie:pip-prefs', onPrefs);
  }, []);

  const showTools = useCallback(() => {
    setToolsVisible(true);
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => {
      if (!rateOpenRef.current) setToolsVisible(false);
    }, 2600);
  }, []);

  useEffect(() => {
    showTools();
    const onActivity = () => showTools();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        (window as unknown as { goPipCloseSelf?: () => void }).goPipCloseSelf?.();
        return;
      }
      showTools();
    };
    window.addEventListener('pointermove', onActivity, { passive: true });
    window.addEventListener('pointerdown', onActivity, { passive: true });
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(hideTimer.current);
      window.removeEventListener('pointermove', onActivity);
      window.removeEventListener('pointerdown', onActivity);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [showTools]);

  useEffect(() => {
    if (rateOpen) {
      window.clearTimeout(hideTimer.current);
      setToolsVisible(true);
    } else {
      showTools();
    }
  }, [rateOpen, showTools]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return undefined;
    el.playbackRate = rate;
    const sync = () => setPlaying(!el.paused);
    sync();
    el.addEventListener('play', sync);
    el.addEventListener('playing', sync);
    el.addEventListener('pause', sync);
    el.addEventListener('ended', sync);
    return () => {
      el.removeEventListener('play', sync);
      el.removeEventListener('playing', sync);
      el.removeEventListener('pause', sync);
      el.removeEventListener('ended', sync);
    };
  }, [videoRef, data.videoId, rate]);

  useEffect(() => {
    let alive = true;
    setDanmakuItems([]);
    setDanmakuLoading(true);
    setDanmakuError(false);
    api
      .dramaDanmaku(data.videoId, data.seriesId, 0, episodeDuration)
      .then((res) => {
        if (alive) setDanmakuItems(normalizeDanmaku(res?.items));
      })
      .catch(() => {
        if (!alive) return;
        setDanmakuItems([]);
        setDanmakuError(true);
      })
      .finally(() => {
        if (alive) setDanmakuLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [data.videoId, data.seriesId, episodeDuration]);

  useEffect(() => {
    let alive = true;
    void loadEmojiMap(data.seriesId)
      .then((map) => {
        if (alive && Object.keys(map).length) setEmojis(map);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [data.seriesId]);

  const applyRate = (value: number) => {
    const next = clampPipRate(value);
    setRate(next);
    setRateOpen(false);
    patchDramaPlayerPrefs({ rate: next });
    broadcastPipPrefs({ rate: next });
    const el = videoRef.current;
    if (el) el.playbackRate = next;
    showTools();
    onPrefsChange?.({ rate: next });
  };

  const toggleDanmaku = () => {
    const next = !danmakuOn;
    setDanmakuOn(next);
    patchDramaPlayerPrefs({ danmakuOn: next });
    broadcastPipPrefs({ danmakuOn: next });
    onPrefsChange?.({ danmakuOn: next });
  };

  const applyQuality = (next: string) => {
    setQualityOpen(false);
    broadcastPipPrefs({ quality: next });
    onQualityChange?.(next);
    onPrefsChange?.({ quality: next });
    showTools();
  };

  const beginDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    (window as unknown as { goPipDrag?: () => void }).goPipDrag?.();
  };

  const beginResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    (window as unknown as { goPipResize?: () => void }).goPipResize?.();
  };

  const beginCornerResize = (corner: 'nw' | 'ne' | 'sw' | 'se', event: ReactPointerEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    event.preventDefault();
    const bridge = goPipBridge();
    if (typeof bridge.goPipResizeFrom === 'function') { bridge.goPipResizeFrom(corner); return; }
    // 没有 Go 四角桥时退回旧的单角入口（独立窗口由系统窗口边框缩放）
    (window as unknown as { goPipResize?: () => void }).goPipResize?.();
  };

  const closePip = () => {
    (window as unknown as { goPipCloseSelf?: () => void }).goPipCloseSelf?.();
  };

  return (
    <>
      <div className="drama-pip-drag" title="按住拖动窗口" onPointerDown={beginDrag} />
      <DanmakuLayer
        videoRef={videoRef}
        videoId={data.videoId}
        items={danmakuItems}
        loading={danmakuLoading}
        error={danmakuError}
        enabled={danmakuOn}
        emojis={emojis}
        self={null}
      />
      {!playing && !busy && (
        <button
          type="button"
          className="drama-pip-bigplay"
          aria-label="播放"
          title="播放"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            const el = videoRef.current;
            if (el?.paused) void el.play().catch(() => undefined);
          }}
        >
          <CaretRightOutlined />
        </button>
      )}
      <div className={`drama-pip-tools${toolsVisible ? ' show' : ''}${rateOpen || qualityOpen ? ' menu-open' : ''}`}>
        <button
          type="button"
          className="drama-pip-tool-btn drama-pip-play-toggle"
          title={playing ? '暂停' : '播放'}
          aria-label={playing ? '暂停' : '播放'}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            const el = videoRef.current;
            if (!el) return;
            if (el.paused) void el.play().catch(() => undefined);
            else el.pause();
            onPlayingReport?.(!el.paused, el.currentTime || 0);
          }}
        >
          {playing ? <PauseOutlined /> : <CaretRightOutlined />}
        </button>
        <button
          type="button"
          className={`drama-pip-tool-btn drama-pip-quality-toggle${qualityOpen ? ' active' : ''}`}
          title={`分辨率：${effectiveQuality || '自动'}`}
          aria-label="画中画分辨率"
          aria-expanded={qualityOpen}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => { event.stopPropagation(); setQualityOpen((v) => !v); showTools(); }}
        >
          {quality ? effectiveQuality || quality : effectiveQuality || '自动'}
        </button>
        <AudioVolumeControl placement="bottom" className="drama-pip-volume" />
        <button
          type="button"
          className={`drama-pip-tool-btn drama-pip-rate-toggle${rate !== 1 ? ' active' : ''}`}
          title={`倍速 ${rate}x`}
          aria-label={`倍速 ${rate}x`}
          aria-expanded={rateOpen}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            setRateOpen((value) => !value);
          }}
        >
          {rate}x
        </button>
        <button
          type="button"
          className={`drama-pip-tool-btn drama-pip-dm-toggle${danmakuOn ? ' on' : ''}`}
          title={danmakuOn ? '关闭画中画弹幕' : '打开画中画弹幕'}
          aria-label={danmakuOn ? '关闭画中画弹幕' : '打开画中画弹幕'}
          aria-pressed={danmakuOn}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            toggleDanmaku();
          }}
        >
          弹
        </button>
        <button
          type="button"
          className="drama-pip-tool-btn drama-pip-close"
          title="关闭画中画"
          aria-label="关闭画中画"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            closePip();
          }}
        >
          ×
        </button>
      </div>
      {qualityOpen && (
        <div className="drama-pip-rate-menu" role="group" aria-label="分辨率" onPointerDown={(event) => event.stopPropagation()} style={{ gridTemplateColumns: 'repeat(2, 92px)' }}>
          <button type="button" className={!quality ? 'active' : ''} onClick={(event) => { event.stopPropagation(); applyQuality(''); }}>自动{effectiveQuality ? `（${effectiveQuality}）` : ''}</button>
          {resolutions.map((item) => (
            <button key={item.label} type="button" className={quality && item.label.toLowerCase() === (effectiveQuality || '').toLowerCase() ? 'active' : ''} onClick={(event) => { event.stopPropagation(); applyQuality(item.label); }}>{item.label}</button>
          ))}
          {!resolutions.length && <span style={{ gridColumn: '1 / -1', fontSize: 11, color: 'rgba(255,255,255,.7)' }}>当前片源仅单一画质</span>}
        </div>
      )}
      {rateOpen && (
        <div
          className="drama-pip-rate-menu"
          role="group"
          aria-label="倍速"
          onPointerDown={(event) => event.stopPropagation()}
        >
          {RATES.map((value) => (
            <button
              key={value}
              type="button"
              className={value === rate ? 'active' : ''}
              onClick={(event) => {
                event.stopPropagation();
                applyRate(value);
              }}
            >
              {value}x
            </button>
          ))}
        </div>
      )}
      {busy && (
        <div className="drama-pip-loading" role="status">
          <i />
          <span>正在加载下一集…</span>
        </div>
      )}
      <PipCornerHandles onResize={beginCornerResize} />
      <div
        className="drama-pip-resize"
        role="separator"
        aria-label="调整画中画窗口大小"
        title="拖动调整大小"
        onPointerDown={beginResize}
      />
    </>
  );
}
