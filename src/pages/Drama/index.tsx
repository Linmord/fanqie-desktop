import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeftOutlined,
  BookOutlined,
  CloseOutlined,
  DownloadOutlined,
  DownOutlined,
  LeftOutlined,
  LikeFilled,
  LikeOutlined,
  LoadingOutlined,
  MessageOutlined,
  RightOutlined,
  StarFilled,
  StarOutlined,
  SwapOutlined,
  UpOutlined,
} from '@ant-design/icons';
import { ConfigProvider, Drawer } from 'antd';
import * as api from '@/services/api';
import DramaControls, { DramaPipOverlay } from '@/components/DramaControls';
import CommentDrawer from '@/components/CommentDrawer';
import DramaCover from '@/components/DramaCover';
import {
  BookOpenIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  CloseIcon,
  CommentSolidIcon,
  DownloadSolidIcon,
  DotsVerticalIcon,
  ExpandIcon,
  PlayTriangleIcon,
  StarSolidIcon,
  SwapIcon,
} from '@/components/DramaMobileIcons';
import ProgressBar from '@/components/ProgressBar';
import InlineLoading from '@/components/InlineLoading';
import NarrationPanel from '@/components/NarrationPanel';
import { useBookshelf } from '@/stores/bookshelf';
import { useDramaPip, type DramaPipSnapshot } from '@/stores/dramaPip';
import { applyBootVolume, usePlayerVolume } from '@/stores/playerVolume';

import { isDramaJobActive, useDramaDownloads, type DramaDownloadJob } from '@/stores/dramaDownloads';
import { useSidebarTabs } from '@/stores/tabs';
import { useAccount } from '@/stores/account';
import { useAudio } from '@/stores/audio';
import { useReader } from '@/stores/reader';
import { useTheme } from '@/stores/theme';
import { useBackground } from '@/stores/background';
import { backgroundPointerResponse } from '@/services/backgroundLogic';
import { readerAntdTheme, readerThemeVars } from '@/components/Reader/readerTheme';
import { addDramaWatchSeconds, rememberDramaWatch } from '@/services/dramaLocal';
import { patchAccountState, readAccountState } from '@/services/accountState';
import { isOfflineDramaQuery, shouldHintOnlineSeriesOffline } from '@/services/dramaOfflinePlay';
import {
  DRAMA_QUALITY_OPTIONS,
  patchDramaPlayerPrefs,
  readDramaPlayerPrefs,
  readDramaQualityPreference,
  resolveCurrentDramaTranscodePlan,
  writeDramaQualityPreference,
} from '@/services/playbackPrefs';
import {
  resolveDramaOrientationPortrait,
  type DramaOrientation,
} from '@/services/dramaOrientation';
import { parseDramaCommentPage, parseDramaTimePoint } from '@/services/dramaParse';
import {
  DRAMA_PREWARM_DELAY_MS,
  DramaPrewarmScheduler,
  dramaPrewarmKey,
  resolveDramaNextPrewarmEpisode,
  resolveDramaPrewarmTarget,
  shouldShowDramaPrewarmBadge,
} from '@/services/dramaPrewarm';
import {
  dramaStreamUrl,
  dramaStreamVideoId,
  latchDramaStreamQuality,
  pickDramaPlaybackQuality,
  pickDramaQuality,
  resolveDramaDownloadQuality,
  withDramaAuthToken,
  type DramaStreamChoice,
} from '@/services/dramaQuality';
import { taskSpeedText } from '@/services/downloadMetrics';
import { warmDramaCovers } from '@/services/dramaCoverCache';
import { coverBackgroundSrc, coverSrc, cssUrlValue } from '@/services/coverCache';
import {
  matchPipQuality,
  parsePipTime,
  pipEntryModeFor,
  shouldEnterInPagePipOnLeave,
  videoPipToggleAction,
} from '@/services/dramaPipLogic';
import {
  DramaMediaController,
  nativeHevcPlaybackSupported,
  type DramaMediaElement,
} from '@/services/dramaMedia';
import {
  DramaSeriesEngine,
  buildSeriesTimeline,
  type SeriesEngineState,
  type SeriesEpisode,
} from '@/services/dramaSeriesPlayer';
import type { DramaPlayMode } from '@/services/playbackPrefs';
import {
  applyOptimisticEpisodeData,
  isCurrentEpisodeSwitch,
  mergeEpisodeMetadata,
} from '@/services/dramaEpisodeSwitch';
import {
  loadDramaAdaptations,
  type DramaAdaptation,
} from '@/services/dramaAdaptations';
import {
  DRAMA_ADAPTATION_KINDS,
  dramaAdaptationCategory,
  dramaSeasonLabel,
  dramaSeasonLabelOf,
  isAudiobookAdaptation,
  mergeDramaAdaptationSources,
  splitDramaAdaptationLayout,
  visibleSeriesGroups,
  type DramaAdaptationKind,
} from '@/services/dramaAdaptationGroups';
import {
  clearDramaSeasonsCache,
  loadDramaSeasons,
  selectEpisodePanelSeasons,
  selectNextSeason,
  toAlbumSeasonItems,
  type AlbumSeasonAdaptation,
} from '@/services/dramaSeasons';
import {
  clearSelectionForSeason,
  currentSeasonIndex as episodeCurrentSeasonIndex,
  downloadableSelectedEpisodes,
  downloadEpisodeState,
  downloadSelectionKey,
  seasonLabelFor,
  seasonScrollHint,
  seasonScrollStep,
  selectAllForSeason,
  toggleDownloadSelection,
  type EpisodeSeason,
} from '@/services/episodeSeasons';
import type {
  Book,
  Chapter,
  DramaPlay,
  DramaRecommendation,
  DramaTimePointEntry,
  DramaTimePointMap,
} from '@/types';
import { imageSrc } from '@/utils/image';
import { humanizeError, toastError, toastInfo, toastOk } from '@/utils/toast';
import {
  DRAMA_NARROW_MAX_WIDTH,
  dramaDragDirection,
  dramaDragFollowOffset,
  dramaDragIsVerticalIntent,
  isDramaNarrowWidth,
  resolveDramaFullscreen,
} from '@/services/dramaNarrowMode';
import {
  beginLocalFullscreenSession,
  createNativeFullscreenCoordinator,
  hasVisibleFullscreenOverlay,
  registerPageEscapeController,
  resolveNativeFullscreenBaseline,
  shouldReleaseBorrowedNative,
  type NativeFullscreenCoordinator,
} from '@/services/fullscreenFlow';

const PROGRESS_STATE_KEY = 'dramaProgress';
const GESTURE_LOCK_MS = 550;
const SWIPE_MIN_PX = 42; // 宽屏触摸门槛；窄屏拖拽见 dramaNarrowMode
/** 已消费的页内浮窗交棒序号（模块级，页面重新挂载后仍记得，避免同一快照恢复两次）。 */
let lastRestoredPipSeq = 0;

function bindAudiobookMediaSession() {
  try {
    const media = navigator.mediaSession;
    if (!media) return;
    const audioState = () => useAudio.getState();
    const play = () => {
      const state = audioState();
      if (state.open && !state.playing) state.toggle();
    };
    const pause = () => {
      const state = audioState();
      if (state.open && state.playing) state.pause();
    };
    const previous = () => {
      if (audioState().open) audioState().step(-1);
    };
    const next = () => {
      if (audioState().open) audioState().step(1);
    };
    media.setActionHandler('play', play);
    media.setActionHandler('pause', pause);
    media.setActionHandler('previoustrack', previous);
    media.setActionHandler('nexttrack', next);
    const state = audioState();
    if (state.open && state.chapterTitle && typeof MediaMetadata !== 'undefined') {
      media.metadata = new MediaMetadata({
        title: state.chapterTitle,
        artist: state.bookTitle,
        album: state.bookTitle,
      });
    } else {
      media.metadata = null;
    }
    media.playbackState = state.open ? (state.playing ? 'playing' : 'paused') : 'none';
  } catch {}
}

type Progress = { videoId: string; index: number; time: number };

/** 计数展示：过万折算成「x.x 万」，零值不显示 */
function countText(n: number | undefined, unit: string): string {
  const v = Number(n) || 0;
  if (v <= 0) return '';
  if (v >= 10000) return `${(v / 10000).toFixed(1).replace(/\.0$/, '')} 万${unit}`;
  return `${v} ${unit}`;
}

/** 顶部「评 xxx」：过万折算成「x.x万」，不够一万显示原数 */
function commentCountText(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const v = Math.max(0, Math.round(n));
  if (v >= 10000) return `${(v / 10000).toFixed(1).replace(/\.0$/, '')}万`;
  return String(v);
}

function adaptationKind(item: DramaAdaptation): string {
  if (isAudiobookAdaptation(item)) return '真人讲书';
  if (item.dramaType) return item.dramaType;
  if (item.contentType === 1002) return 'AI短剧';
  if (item.contentType === 1004) return item.videoCategory === 'ai_video' ? 'AI剧' : '漫剧';
  if (item.contentType === 1007) return 'AI漫剧';
  if (item.contentType === 1) return '真人剧';
  return '短剧';
}

function readProgress(seriesId: string): Progress | null {
  const saved = readAccountState<Record<string, Progress> | null>(PROGRESS_STATE_KEY, null);
  const raw = saved && typeof saved === 'object' ? saved[seriesId] : undefined;
  if (raw?.videoId) {
    return {
      videoId: String(raw.videoId),
      index: Math.max(1, Number(raw.index) || 1),
      time: Math.max(0, Number(raw.time) || 0),
    };
  }
  return null;
}

function writeProgress(seriesId: string, p: Progress) {
  const saved = readAccountState<Record<string, Progress> | null>(PROGRESS_STATE_KEY, null);
  const map = saved && typeof saved === 'object'
    ? { ...(saved as Record<string, Progress>) }
    : {};
  map[seriesId] = p;
  patchAccountState({ [PROGRESS_STATE_KEY]: map });
}

/** 清晰度偏好按账号保存，不分剧：同一账号选过 1080p，换一部也尽量用 1080p。 */
function readQuality(): string {
  return readDramaQualityPreference();
}

function writeQuality(quality: string) {
  writeDramaQualityPreference(quality);
}

/** 全剧模式播放列表：按集数升序，duration 缺失按 0 占位（后续由 init 头真实时长修正）。 */
function toSeriesEpisodes(d: DramaPlay | null | undefined): SeriesEpisode[] {
  if (!d) return [];
  return (d.episodes || [])
    .filter((ep) => !!ep.videoId)
    .map((ep, i) => ({
      videoId: ep.videoId,
      index: Number.isFinite(Number(ep.index)) && Number(ep.index) > 0 ? Number(ep.index) : i + 1,
      duration: Number(ep.duration) || 0,
      needUnlock: !!ep.needUnlock,
      title: ep.title || '',
    }))
    .sort((a, b) => a.index - b.index);
}

// 剧↔原著映射缓存：从原著页返回时先用缓存把原著条显示回来，后台再刷新；刷新失败/返回空也不冲掉已有的条
const novelMapCache = new Map<string, DramaTimePointMap>();
const novelChaptersCache = new Map<string, Chapter[]>();

function RcHScroll({
  children,
  className = '',
  label = '横向滚动',
}: {
  children: ReactNode;
  className?: string;
  label?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);
  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    setCanLeft(el.scrollLeft > 4);
    setCanRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    update();
    el.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    observer?.observe(el);
    return () => {
      el.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      observer?.disconnect();
    };
  }, [update, children]);
  const step = (dir: number) => {
    const el = ref.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(132, Math.round(el.clientWidth * 0.72)), behavior: 'smooth' });
  };
  return (
    <div className="drama-rc-row-wrap">
      <button
        type="button"
        className={`drama-rc-scroll-hot is-left${canLeft ? ' is-available' : ''}`}
        aria-label={`${label}向左`}
        tabIndex={-1}
        disabled={!canLeft}
        onClick={() => step(-1)}
      >
        <LeftOutlined />
      </button>
      <div ref={ref} className={`drama-rc-row${className ? ` ${className}` : ''}`}>
        {children}
      </div>
      <button
        type="button"
        className={`drama-rc-scroll-hot is-right${canRight ? ' is-available' : ''}`}
        aria-label={`${label}向右`}
        tabIndex={-1}
        disabled={!canRight}
        onClick={() => step(1)}
      >
        <RightOutlined />
      </button>
    </div>
  );
}

/** 选集面板的季条：不再露出横向滚动条，改成左右两侧的 ‹ › 指示器。
 *  · 只有该方向还有没显示的季时才显示指示器（够宽时两侧都不出现、也不占位）
 *  · 点一下翻一屏，仍能选到每一季；切季逻辑不在这里，只负责滚动 */
function SeasonScrollStrip({
  children,
  activeKey = '',
}: {
  children: ReactNode;
  activeKey?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [hint, setHint] = useState({ canLeft: false, canRight: false });
  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const next = seasonScrollHint(el.scrollLeft, el.clientWidth, el.scrollWidth);
    // 值没变就不换对象，避免 effect 每次重跑时白刷一轮
    setHint((prev) => (prev.canLeft === next.canLeft && prev.canRight === next.canRight ? prev : next));
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    update();
    el.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    observer?.observe(el);
    return () => {
      el.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      observer?.disconnect();
    };
  }, [update, children]);
  // 浏览季变了：把当前季胶囊滚进可见区，指示器跟着重算（切季不切播放，行为不变）
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const chip = el.querySelector('.drama-fs-season-chip.active') as HTMLElement | null;
    if (!chip) return;
    const chipRect = chip.getBoundingClientRect();
    const barRect = el.getBoundingClientRect();
    const pad = 8;
    if (chipRect.left < barRect.left + pad) {
      el.scrollLeft -= barRect.left + pad - chipRect.left;
    } else if (chipRect.right > barRect.right - pad) {
      el.scrollLeft += chipRect.right - barRect.right + pad;
    }
    update();
  }, [activeKey, update]);
  const step = (dir: number) => {
    const el = ref.current;
    if (!el) return;
    el.scrollBy({ left: dir * seasonScrollStep(el.clientWidth), behavior: 'smooth' });
  };
  return (
    <div className="drama-fs-season-nav">
      <button
        type="button"
        className={`drama-fs-season-arrow is-left${hint.canLeft ? ' is-available' : ''}`}
        aria-label="往前看更早的季"
        title="往前看更早的季"
        tabIndex={-1}
        disabled={!hint.canLeft}
        onClick={() => step(-1)}
      >
        <LeftOutlined />
      </button>
      <div ref={ref} className="drama-fs-season-bar" role="tablist" aria-label="选择季">
        {children}
      </div>
      <button
        type="button"
        className={`drama-fs-season-arrow is-right${hint.canRight ? ' is-available' : ''}`}
        aria-label="往后看更晚的季"
        title="往后看更晚的季"
        tabIndex={-1}
        disabled={!hint.canRight}
        onClick={() => step(1)}
      >
        <RightOutlined />
      </button>
    </div>
  );
}

export default function Drama() {
  const { seriesId = '' } = useParams();
  const nav = useNavigate();
  // 应用内自建画中画窗口：?pip=1&pipVideoId=...&pipTime=...&pipQuality=...
  const pipBoot = useMemo(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    if (params.get('pip') !== '1') return null;
    const rawTime = Number(params.get('pipTime') || '');
    const rawRate = Number(params.get('pipRate') || '');
    const rawDanmaku = params.get('pipDanmaku');
    const rawVolume = Number(params.get('pipVolume') || '');
    const rawLastAudible = Number(params.get('pipLastAudible') || '');
    const rawMuted = params.get('pipMuted');
    const rawGlobalTime = params.get('pipGlobalTime');
    const rawPlaying = params.get('pipPlaying');
    return {
      videoId: params.get('pipVideoId') || '',
      time: Number.isFinite(rawTime) && rawTime > 0 ? rawTime : 0,
      seriesMode: params.get('pipSeriesMode') === '1',
      // 缺参必须是 null 而不是 0，否则全剧 PiP 会从第 1 集片头开始。
      globalTime: rawGlobalTime != null && Number.isFinite(Number(rawGlobalTime)) && Number(rawGlobalTime) >= 0
        ? Number(rawGlobalTime)
        : null,
      playing: rawPlaying === '1' ? true : rawPlaying === '0' ? false : null,
      quality: params.get('pipQuality') || '',
      rate: Number.isFinite(rawRate) && rawRate >= 0.5 && rawRate <= 3 ? rawRate : null,
      danmakuOn: rawDanmaku === '1' ? true : rawDanmaku === '0' ? false : null,
      // 新开窗的 store 可能在 appState 水合前就拿到默认音量：主窗把当前音量（含静音态）一并带过来。
      volume: Number.isFinite(rawVolume) && rawVolume >= 0 && rawVolume <= 1 ? rawVolume : null,
      muted: rawMuted === '1' ? true : rawMuted === '0' ? false : null,
      lastAudible: Number.isFinite(rawLastAudible) && rawLastAudible > 0 && rawLastAudible <= 1
        ? rawLastAudible
        : null,
    };
  }, []);
  const pipMode = !!pipBoot;
  // 离线全剧入口：仅用本地已下载分集重建播放数据，不依赖远端 remux。
  const offlineMode = useMemo(() => {
    if (typeof window === 'undefined' || pipMode) return false;
    return isOfflineDramaQuery(window.location.search);
  }, [pipMode]);
  const nativePipBridge = typeof window !== 'undefined'
    && typeof (window as unknown as { goPipOpen?: unknown }).goPipOpen === 'function';
  const [nativePipActive, setNativePipActive] = useState(false);
  const nativePipActiveRef = useRef(false);
  nativePipActiveRef.current = nativePipActive;
  // 浏览器模式原生视频 PiP（桌面壳 goPipOpen 窗口走 nativePipActive，两者分开：
  // 原生视频 PiP 与主播放器共用同一个 <video>，换源时不能把主播放器 pause/销毁）。
  const [videoPipActive, setVideoPipActive] = useState(false);
  const videoPipActiveRef = useRef(false);
  const pipStateRef = useRef<{
    videoId?: string;
    seriesId?: string;
    index?: number;
    time?: number;
    globalTime?: number;
    seriesMode?: boolean;
    playing?: boolean;
    rate?: number;
    danmakuOn?: boolean;
    quality?: string;
    effectiveQuality?: string;
  } | null>(null);
  const pipSyncFromPipRef = useRef(false);
  const pipPendingTargetRef = useRef<{ videoId: string; at: number; source: 'main' | 'pip' } | null>(null);
  const pipPendingSeriesRef = useRef<{ seriesId: string; at: number } | null>(null);
  const pipNavTargetRef = useRef<{ seriesId: string; videoId: string; time: number } | null>(null);
  const pipCloseByMainPlayRef = useRef(false);
  const dataRef = useRef<DramaPlay | null>(null);
  const seriesIdRef = useRef(seriesId);
  const playEpisodeRef = useRef<(videoId: string) => void>(() => undefined);
  const pipReportRef = useRef<() => void>(() => undefined);
  const pipEventRef = useRef<(payload: string) => void>(() => undefined);
  const readerTheme = useReader((s) => s.settings.theme);
  const appDark = useTheme((s) => s.dark);
  const themeVars = useMemo(() => readerThemeVars(readerTheme, appDark), [readerTheme, appDark]);
  const antdDramaTheme = useMemo(() => readerAntdTheme(themeVars), [themeVars]);
  const [data, setData] = useState<DramaPlay | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [switching, setSwitching] = useState(false);
  // 首次点开或换源要先下载密文并解密，这期间给个明确提示
  const [preparing, setPreparing] = useState(false);
  const [showLoading, setShowLoading] = useState(false);
  const [episodeIntro, setEpisodeIntro] = useState<{ key: number; index: number; durationMs: number } | null>(null);
  const episodeIntroTimerRef = useRef(0);
  const episodeIntroShownRef = useRef('');
  const [prepProgress, setPrepProgress] = useState<{ stage: string; percent: number } | null>(null);
  const [wasmProgress, setWasmProgress] = useState<number | null>(null);
  const [videoError, setVideoError] = useState('');
  // 主地址放不出来时退到备用地址
  const [useBackup, setUseBackup] = useState(false);
  const [portrait, setPortrait] = useState(() => resolveDramaOrientationPortrait(
    readDramaPlayerPrefs().orientation,
    0,
    0,
  ));
  /** 本次播放页会话生效的播放方向设置（打开/换剧时从全局偏好读取）。 */
  const orientationRef = useRef<DramaOrientation>('auto');
  /** 用户本次播放页会话是否手动切过横竖屏；手动切换只影响当前页面，不写全局设置。 */
  const manualPortraitOverrideRef = useRef(false);
  const [favoriteBusy, setFavoriteBusy] = useState(false);
  const [likeBusy, setLikeBusy] = useState(false);
  const [liked, setLiked] = useState(false);
  const [likeCount, setLikeCount] = useState(0);
  const likeVideoRef = useRef('');
  const [likeOverrides, setLikeOverrides] = useState<Record<string, { liked: boolean; count: number }>>({});
  const [downloadMode, setDownloadMode] = useState(false);
  // 勾选按「剧 id + 集 id」记（见 services/episodeSeasons），切季不串、切回恢复
  const [downloadSelected, setDownloadSelected] = useState<Set<string>>(() => new Set());
  // 选集面板浏览季：仅面板内切换，不切播放；面板关闭重开回到当前播放季
  const [episodePanelSeasonId, setEpisodePanelSeasonId] = useState('');
  const [episodePanelSeasonsData, setEpisodePanelSeasonsData] = useState<Record<string, EpisodeSeason>>({});
  const [episodePanelSeasonLoadingId, setEpisodePanelSeasonLoadingId] = useState('');
  const [episodePanelSeasonError, setEpisodePanelSeasonError] = useState('');
  const [downloaded, setDownloaded] = useState<Set<string>>(() => new Set());
  const [cachedQualities, setCachedQualities] = useState<Set<string>>(() => new Set());
  const [cachedAny, setCachedAny] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  // 评论面板：集评 / 剧评都由面板内的 tab 切，外层只负责开关
  const [commentOpen, setCommentOpen] = useState(false);
  // 顶部评论按钮显示当前集集评数；剧评数只放在悬停提示里
  const [epCommentCount, setEpCommentCount] = useState<number | null>(null);
  const [seriesCommentCount, setSeriesCommentCount] = useState<number | null>(null);
  // 全屏/竖屏的右侧切集条与选集面板
  const [episodesOpen, setEpisodesOpen] = useState(false);
  const [shortcutTipsOpen, setShortcutTipsOpen] = useState(false);
  const [autoNext, setAutoNext] = useState(() => readDramaPlayerPrefs().autoNext);
  // 全剧无缝长片模式（方案 A）：单 video + 单条全剧时间轴，默认分集不改变老行为
  const [playMode, setPlayMode] = useState<DramaPlayMode>(() => (
    offlineMode ? 'series' : readDramaPlayerPrefs().playMode
  ));
  const [seriesActive, setSeriesActive] = useState(false);
  const seriesActiveRef = useRef(false);
  const [seriesState, setSeriesState] = useState<SeriesEngineState | null>(null);
  const seriesStateRef = useRef<SeriesEngineState | null>(null);
  const [seriesUnlockIndex, setSeriesUnlockIndex] = useState<number | null>(null);
  const [seriesError, setSeriesError] = useState('');
  const seriesEngineRef = useRef<DramaSeriesEngine | null>(null);
  const seriesEngineSeriesRef = useRef('');
  /** 当前引擎实际在播的清晰度；与 UI 偏好分开跟踪，避免 PiP 中改画质后关窗误判无需重建。 */
  const seriesEngineQualityRef = useRef('');
  /** 全剧原生 PiP 激活期间 PiP 上报的目标清晰度（主窗不提前重启隐藏引擎）。 */
  const pipSeriesQualityRef = useRef<string | null>(null);
  const seriesStateSnapshotRef = useRef<SeriesEngineState | null>(null);
  const [seriesReloadNonce, setSeriesReloadNonce] = useState(0);
  // 全屏布局：页内全屏只铺满播放页；播放器全屏还切窗体全屏。
  // 最窄宽度自动全屏只合成 effective*，不改手动位，拉宽即恢复。
  const [fullscreen, setFullscreen] = useState(false);
  const [inPageFullscreen, setInPageFullscreen] = useState(false);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [nativeReady, setNativeReady] = useState(false);
  const [narrowMode, setNarrowMode] = useState<boolean>(() => (
    typeof window !== 'undefined' && isDramaNarrowWidth(window.innerWidth)
  ));
  // 短剧模式下手动退出后抑制本次自动合成；拉宽复位。
  const [narrowAutoSuppressed, setNarrowAutoSuppressed] = useState(false);
  const effectiveFullscreen = resolveDramaFullscreen({
    manualFullscreen: fullscreen,
    manualInPageFullscreen: inPageFullscreen,
    narrowMode: narrowMode && !narrowAutoSuppressed,
  });
  const isFullscreen = effectiveFullscreen.fullscreen;
  const isInPageFullscreen = effectiveFullscreen.inPageFullscreen;
  const isPlayerFullscreen = effectiveFullscreen.playerFullscreen;
  // 播放器全屏内的左右侧栏：竖屏视频默认展开两侧，横屏默认关闭；由控制条「简 / 探」钮切换
  const [fullLeftVisible, setFullLeftVisible] = useState(false);
  const [fullRightVisible, setFullRightVisible] = useState(false);
  // 统一使用新剧场播放页；portrait 只决定页面内的竖屏 / 横屏布局。
  const theater = true;
  const [playingNow, setPlayingNow] = useState(false);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [mobileInfoOpen, setMobileInfoOpen] = useState(false);
  // 窄屏标题上方「弹」钮控制的弹幕输入行（控制器受控）
  const [danmakuRowOpen, setDanmakuRowOpen] = useState(false);
  const [playerPanelOpen, setPlayerPanelOpen] = useState(false);
  // 右侧「更多短剧」探索卡：窄一点时半隐、点击弹出；页面够宽时收成右缘竖签，点开完整展开并挤走左简介栏
  const [rightCardOpen, setRightCardOpen] = useState(false);
  // 页面全宽时右侧探索卡默认收成边缘标签，点开完整展开并把左简介栏挤走；关闭后左栏回来
  const [wideExploreClosed, setWideExploreClosed] = useState(() => (
    typeof window !== 'undefined' && window.matchMedia('(min-width: 960px)').matches
  ));
  const [autoExplore, setAutoExplore] = useState(() => (
    typeof window !== 'undefined' && window.matchMedia('(min-width: 960px)').matches
  ));
  // 竖屏居中布局：左栏被居中播放器挤掉一截时，点左栏把视野向右平移露出完整左栏
  const [leftViewOpen, setLeftViewOpen] = useState(false);
  const [leftViewShift, setLeftViewShift] = useState(0);
  const [recItems, setRecItems] = useState<DramaRecommendation[]>([]);
  const [recStatus, setRecStatus] = useState<'idle' | 'loading' | 'done' | 'error'>('idle');
  const recBusyRef = useRef(false);
  const recRequestRef = useRef(0);
  // 移动端播放器浮层：鼠标移出画面或停手几秒后淡出，只留视频。
  // 用 ref + classList 直接切 chrome-hidden，避免每次鼠标进出都重渲染整个播放页。
  const chromeTimerRef = useRef<number | undefined>(undefined);
  const chromeHiddenRef = useRef(false);
  const chromeWakeAtRef = useRef(0);
  const controlsWakeAtRef = useRef(0);
  const mainRef = useRef<HTMLDivElement | null>(null);
  const chromeBootedRef = useRef(false);
  const overlayOpenRef = useRef(false);
  const quietOverlayRef = useRef(false);
  const pageRef = useRef<HTMLDivElement>(null);
  const parallaxRef = useRef<HTMLDivElement>(null);
  const pointerGlowRef = useRef<HTMLElement>(null);
  const fullscreenSessionRef = useRef<{ nativeWasOn: boolean } | null>(null);
  const nativeFullscreenRef = useRef(false);
  // 异步原生全屏桥串行化：避免快速 exit→enter / enter→exit 时在途调用覆盖最新期望
  const nativeCoordinatorRef = useRef<NativeFullscreenCoordinator | null>(null);
  if (!nativeCoordinatorRef.current) {
    nativeCoordinatorRef.current = createNativeFullscreenCoordinator({
      setFullScreen: (on) => api.setFullScreen(on),
      isFullScreen: () => api.isFullScreen(),
      toggleFullScreen: () => api.toggleFullScreen(),
    });
  }
  const nativeCoordinator = nativeCoordinatorRef.current;
  const nativeBaseline = useCallback(
    () => resolveNativeFullscreenBaseline(
      nativeCoordinator.confirmed() ?? nativeFullscreenRef.current,
      nativeCoordinator.pendingDesired(),
    ),
    [nativeCoordinator],
  );
  const backgroundMotion = useBackground((s) => s.motion);
  const backgroundSpeed = useBackground((s) => s.speed);
  // 剧↔原著映射，用来出「本集原著」
  const [novelMap, setNovelMap] = useState<DramaTimePointMap | null>(null);
  // 切剧抽屉：同一个原著下的其他改编剧，数据来自 timepoint 的 video_cover_map
  const [switchOpen, setSwitchOpen] = useState(false);
  // 其他改编按类型筛选：漫剧 / 真人剧 / AI剧 / 听书
  const [otherKind, setOtherKind] = useState<DramaAdaptationKind | ''>('');
  // 真人讲书直接在短剧页起播并打开全屏口播稿，不再跳去原著目录页
  const [narrationOpen, setNarrationOpen] = useState(false);
  const [narrationStarting, setNarrationStarting] = useState(false);
  const narrationStartRef = useRef(0);
  // 带标题/集数的改编剧列表；video_cover_map 缺字段时用封面表兜底
  const [switchItems, setSwitchItems] = useState<DramaAdaptation[]>([]);
  // 后端合集季列表（dramaSeasons RPC）：无原著时也能拿到同一合集的有序季列表
  const [albumSeasonItems, setAlbumSeasonItems] = useState<AlbumSeasonAdaptation[]>([]);
  // 清晰度：'' = 自动（最高档）；设置过的档位会按高度找最接近的一档
  const [quality, setQuality] = useState(() => (pipBoot?.quality || readQuality()));
  const [downloadQuality, setDownloadQuality] = useState(readQuality);
  const [streamChoice, setStreamChoice] = useState<DramaStreamChoice>({ videoId: '', quality: '' });
  // 浏览器侧真正预热就绪的下一集流地址（由 MediaController 确认已拿到首帧数据后才写入）
  const [prewarmReadySource, setPrewarmReadySource] = useState('');
  const downloadPreferenceRef = useRef(downloadQuality);
  downloadPreferenceRef.current = downloadQuality;
  const [qualityLoading, setQualityLoading] = useState(false);
  const [qualityError, setQualityError] = useState('');
  const [qualityRetryKey, setQualityRetryKey] = useState(0);
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine);
  // 切清晰度/补到清晰度列表时会重建 src，同集换源前记下进度，metadata 就绪后 seek 回去
  const pendingSeekRef = useRef<number | null>(null);
  // 记录 pendingSeekRef 是否来自 stopSeriesMode({ resumeEpisode: true }) 的续播目标；
  // startSeriesMode 清理旧 pendingSeek 时不能把这个续播目标误清掉。
  const resumeSeekPendingRef = useRef(false);
  const qualityFallbackRef = useRef('');
  const loadedStreamRef = useRef('');
  // 切集请求序号：后发请求生效，先发但晚回的 dramaPlay 结果直接丢弃。
  const playRequestSeqRef = useRef(0);
  const pendingSwitchRef = useRef<{ seq: number; videoId: string } | null>(null);
  // 乐观切集前已确认的剧集数据，RPC 失败时回退到它，避免多次连点回退到中间态。
  const switchBaseDataRef = useRef<DramaPlay | null>(null);
  // 同一原著下的其他改编剧。优先后端探活后的完整列表（标题/集数/季数），
  // 探活还没回来时先用 video_cover_map 的封面占位，避免抽屉打开是空的。
  const currentSeriesId = data?.seriesId || seriesId;
  const switchOptions = (() => {
    if (switchItems.length) {
      return switchItems.map((item, i) => ({
        seriesId: item.seriesId,
        cover: item.cover,
        label: item.title || `改编 ${i + 1}`,
        episodes: item.episodeCount,
        contentType: item.contentType,
        videoPlatform: item.videoPlatform,
        videoCategory: item.videoCategory,
        dramaType: item.dramaType,
        relatedAlbumId: item.relatedAlbumId || '',
        current: item.seriesId === currentSeriesId,
        main: item.isMain,
      }));
    }
    const cover = novelMap?.videoCover ?? {};
    const ids = Array.from(new Set([
      currentSeriesId,
      ...(novelMap?.seriesIds || []),
    ].filter(Boolean)));
    return ids.map((id, i) => ({
      seriesId: id,
      cover: cover[id],
      label: id === currentSeriesId ? '当前短剧' : `改编 ${i + 1}`,
      episodes: 0,
      contentType: 0,
      videoPlatform: 0,
      videoCategory: '',
      dramaType: '',
      relatedAlbumId: '',
      current: id === currentSeriesId,
      main: id === novelMap?.seriesIds?.[0],
    }));
  })();
  const switchLayout = splitDramaAdaptationLayout(switchOptions.map((item, i) => ({
    seriesId: item.seriesId,
    cover: item.cover,
    title: item.label,
    episodeCount: item.episodes,
    contentType: item.contentType,
    videoPlatform: item.videoPlatform,
    videoCategory: item.videoCategory,
    dramaType: item.dramaType,
    relatedAlbumId: item.relatedAlbumId,
    playable: true,
    isMain: item.main,
    order: i,
  })));
  // 真正的下一季要按详情返回的稳定 seriesId 查；抽屉里的封面候选可能在列表还没探活完成时
  // 只有临时 label 而没有正确 title，那种列表不能拿来自动跳季。
  const seriesLayout = useMemo(
    () => splitDramaAdaptationLayout(mergeDramaAdaptationSources(switchItems, albumSeasonItems)),
    [switchItems, albumSeasonItems],
  );
  // 无原著短剧（如《算死仙》）没有原著改编列表，用合集季列表分组兜底。
  const albumLayout = useMemo(() => splitDramaAdaptationLayout(albumSeasonItems), [albumSeasonItems]);
  // 下一季优先按合集季列表顺序取，不在合集里时回退原著改编剧的系列分组
  const nextSeason = useMemo(
    () => selectNextSeason(albumSeasonItems, seriesLayout, currentSeriesId),
    [albumSeasonItems, seriesLayout, currentSeriesId],
  );
  // 选集面板季条：合集季列表 ≥2 且含当前剧时优先用它，否则回退系列分组（≥2 季才显示）
  const episodePanelSeasonList = useMemo(
    () => selectEpisodePanelSeasons(albumSeasonItems, seriesLayout, currentSeriesId),
    [albumSeasonItems, seriesLayout, currentSeriesId],
  );
  const episodePanelSeasonIndex = episodeCurrentSeasonIndex(episodePanelSeasonList, currentSeriesId);
  const browsingSeasonId = episodesOpen && episodePanelSeasonId
    && episodePanelSeasonList.some((s) => s.seriesId === episodePanelSeasonId)
    ? episodePanelSeasonId
    : (episodePanelSeasonList[Math.max(0, episodePanelSeasonIndex)]?.seriesId || currentSeriesId);
  const browsingSeasonIdRef = useRef('');
  browsingSeasonIdRef.current = browsingSeasonId;
  const browsingSeason = episodePanelSeasonList.find((s) => s.seriesId === browsingSeasonId);
  const browsingSeasonIndex = Math.max(0, episodePanelSeasonList.findIndex((s) => s.seriesId === browsingSeasonId));
  const browsingSeasonData: EpisodeSeason | undefined = browsingSeasonId === currentSeriesId && data
    ? { seriesId: currentSeriesId, label: browsingSeason?.label || '', title: data.title, cover: data.cover, episodes: data.episodes, episodeCount: data.episodeCount || data.episodes.length }
    : episodePanelSeasonsData[browsingSeasonId];
  const browsingEpisodes = browsingSeasonData?.episodes || [];
  const otherCounts: Record<DramaAdaptationKind, number> = { comic: 0, live: 0, ai: 0, audio: 0 };
  for (const item of switchLayout.other) {
    const kind = dramaAdaptationCategory(item);
    if (kind) otherCounts[kind] += 1;
  }
  const availableKinds = DRAMA_ADAPTATION_KINDS.filter(({ key }) => otherCounts[key] > 0);
  const effectiveOtherKind = otherKind && otherCounts[otherKind] > 0 ? otherKind : availableKinds[0]?.key || '';
  const visibleOther = availableKinds.length
    ? switchLayout.other.filter((item) => dramaAdaptationCategory(item) === effectiveOtherKind)
    : [];
  const resolutions = data?.resolutions || [];
  const resolutionKey = resolutions.map((item) => item.label).join('\u0001');
  const effectiveQuality = pickDramaPlaybackQuality(resolutions, quality);
  const fallbackQuality = resolutions.find((item) => item.default)?.label || data?.defaultResolution || '';
  const fallbackPlaybackQuality = pickDramaPlaybackQuality(resolutions, fallbackQuality) || fallbackQuality;
  const playbackQuality = latchDramaStreamQuality(
    streamChoice,
    data?.videoId || '',
    resolutions,
    quality,
  ).quality;
  const streamSrc = data
    ? dramaStreamUrl(data.videoId, playbackQuality, online)
    : '';
  const videoSrc = useBackup && data?.backupUrl ? data.backupUrl : streamSrc;
  const [novelChapters, setNovelChapters] = useState<Chapter[]>([]);
  const savedRef = useRef<Progress | null>(null);
  const [mediaController] = useState(() => new DramaMediaController());
  const videoRef = useRef<DramaMediaElement | null>(mediaController);
  const playerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const mediaActionsRef = useRef<{
    play: () => void;
    pause: () => void;
    previous: () => void;
    next: () => void;
  } | null>(null);
  const activeEpRef = useRef<HTMLButtonElement | null>(null);
  const fsActiveEpRef = useRef<HTMLButtonElement | null>(null);
  const lastSave = useRef(0);
  const lastCloudSave = useRef(0);
  const watchTick = useRef(0);
  const gestureLock = useRef(0);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const prewarmSchedulerRef = useRef<DramaPrewarmScheduler | null>(null);
  if (!prewarmSchedulerRef.current) prewarmSchedulerRef.current = new DramaPrewarmScheduler();
  // 从上一季最后一集自动续播下一季时，强制下一季从第一集开始，不读取它上次的进度
  const autoFirstSeriesRef = useRef('');
  // 选集面板点别季某一集时记下目标 videoId，切季回来直接播那一集
  const pendingNavEpisodeRef = useRef('');
  const seriesKey = data?.seriesId || seriesId;
  // 合集季列表：按当前剧 seriesId 拉取，切剧时清理旧数据并丢弃过期响应
  useEffect(() => {
    const id = String(seriesKey || '').trim();
    setAlbumSeasonItems([]);
    if (!id) return;
    let alive = true;
    loadDramaSeasons(id)
      .then((res) => {
        if (!alive) return;
        setAlbumSeasonItems(toAlbumSeasonItems(res, id));
      })
      .catch(() => {
        if (alive) setAlbumSeasonItems([]);
      });
    return () => {
      alive = false;
    };
  }, [seriesKey]);
  const user = useAccount((s) => s.user);
  const currentAccountId = useAccount((s) => s.currentAccountId);
  const loggedIn = !!user;
  const viewerKey = user?.id || 'guest';
  const accountScopeRef = useRef<string | null>(null);
  const addToShelf = useBookshelf((s) => s.add);
  const removeFromShelf = useBookshelf((s) => s.remove);
  const isFav = useBookshelf((s) => !!seriesKey && s.items.some((i) => i.book.id === seriesKey));
  const openSidebarTab = useSidebarTabs((s) => s.openTab);
  const downloadJob = useDramaDownloads((s) => s.jobs[seriesKey]);
  const panelDownloadJobBySeason = useDramaDownloads((s) => s.jobs[browsingSeasonId || seriesKey]) as DramaDownloadJob | undefined;
  const startDownloadTask = useDramaDownloads((s) => s.start);
  const stopDownloadTask = useDramaDownloads((s) => s.stop);
  const resumeDownloadTask = useDramaDownloads((s) => s.resume);
  const removeDownloadTask = useDramaDownloads((s) => s.remove);
  const downloading = isDramaJobActive(downloadJob);
  // 面板内的已下载/下载中状态都按当前浏览季计算，已下载集合跨季合并保留
  const panelJobActive = isDramaJobActive(panelDownloadJobBySeason);
  const panelCachedIds = new Set(downloaded);
  panelDownloadJobBySeason?.downloadedIds?.forEach((id) => panelCachedIds.add(id));
  const panelDownloadingIds = panelJobActive && panelDownloadJobBySeason
    ? panelDownloadJobBySeason.episodes
      .map((episode) => episode.videoId)
      .filter((id) => !panelCachedIds.has(id) && !panelDownloadJobBySeason.failedIds.includes(id))
    : [];
  const downloadProgress = panelDownloadJobBySeason
    ? {
      done: panelDownloadJobBySeason.done,
      failed: panelDownloadJobBySeason.failed,
      skipped: panelDownloadJobBySeason.skipped,
      total: panelDownloadJobBySeason.total,
      index: panelDownloadJobBySeason.index,
      percent: panelDownloadJobBySeason.percent,
      overall: panelDownloadJobBySeason.overall,
      stage: panelDownloadJobBySeason.stage,
      speedBps: panelDownloadJobBySeason.speedBps,
      etaSec: panelDownloadJobBySeason.etaSec,
      quality: panelDownloadJobBySeason.quality,
    }
    : null;
  const downloadError = downloadJob?.state === 'error' ? downloadJob.error : '';
  const downloadNotice = downloadJob?.state === 'done' ? downloadJob.message : '';
  const preferredDownloadQuality = resolveDramaDownloadQuality(resolutions, downloadQuality)
    || effectiveQuality
    || data?.defaultResolution
    || '';
  const chosenDownloadQuality = downloadQuality || downloadJob?.quality || preferredDownloadQuality;
  const downloadQualityRef = useRef('');
  downloadQualityRef.current = chosenDownloadQuality;
  const downloadQualityValue = downloadQuality || '';
  const hasData = !!data;

  useEffect(() => {
    if (!(switching || preparing)) {
      setShowLoading(false);
      return;
    }
    const timer = window.setTimeout(() => setShowLoading(true), 450);
    return () => window.clearTimeout(timer);
  }, [preparing, switching]);

  useEffect(() => {
    setEpisodeIntro(null);
    window.clearTimeout(episodeIntroTimerRef.current);
  }, [data?.videoId]);

  useEffect(() => () => {
    window.clearTimeout(episodeIntroTimerRef.current);
  }, []);

  // 页内浮窗序号：离开播放页进入页内画中画时递增并记下当前快照，回来时恢复。
  const inPagePipEnteredRef = useRef(false);
  const pipModeState = useDramaPip((s) => s.mode);
  // 不订阅 snapshot：主播放时快照每 1.5s 写入一次，订阅会让整个播放页每 1.5s 全量重渲染。
  // 需要恢复时在 effect 里用 getState() 取当时快照即可（切回 main 会递增 seq 触发恢复）。
  const pipSeq = useDramaPip((s) => s.seq);

  // 页内浮窗还挂着 A 剧时进入 B 剧：A 的浮窗已因 onDramaPage 被静默隐藏销毁，store 必须同步作废。
  // 否则 mode 仍停在 inpage/savedView 残留，B 离开短剧页时收窗被挡住，之后还会拿 A 的旧快照重新起播。
  useEffect(() => {
    if (!seriesId) return;
    useDramaPip.getState().reconcileInPagePipForSeries(seriesId);
  }, [seriesId]);

  const buildPipSnapshot = useCallback((playingOverride?: boolean): DramaPipSnapshot | null => {
    if (!data) return null;
    const prefs = readDramaPlayerPrefs();
    const videoEl = videoRef.current?.getVideoElement?.() ?? null;
    const liveSnap = useDramaPip.getState().snapshot;
    const sameEpisode = liveSnap?.seriesId === (data.seriesId || seriesId) && liveSnap?.videoId === data.videoId;
    const series = seriesActiveRef.current ? seriesStateRef.current : null;
    const liveTime = series
      ? series.localTime
      : (videoEl && Number.isFinite(videoEl.currentTime)
        ? videoEl.currentTime
        : (videoRef.current?.currentTime || 0));
    // 播放器已被拆掉（离开页面卸载中）时退到上一拍写下的快照进度，避免从头播。
    const time = liveTime > 0 ? liveTime : (sameEpisode ? (liveSnap?.time || 0) : 0);
    return {
      seriesId: data.seriesId || seriesId,
      videoId: series ? (series.episodeVideoId || data.videoId) : data.videoId,
      index: series ? (series.episodeNumber || data.index) : data.index,
      title: data.title,
      time,
      playing: typeof playingOverride === 'boolean' ? playingOverride : (!!videoEl && !videoEl.paused && !videoEl.ended),
      rate: sameEpisode && typeof liveSnap?.rate === 'number' ? liveSnap.rate : prefs.rate,
      danmakuOn: sameEpisode && typeof liveSnap?.danmakuOn === 'boolean' ? liveSnap.danmakuOn : prefs.danmakuOn,
      quality: sameEpisode && typeof liveSnap?.quality === 'string' ? liveSnap.quality : quality,
      effectiveQuality: sameEpisode && liveSnap?.effectiveQuality ? liveSnap.effectiveQuality : (effectiveQuality || data.defaultResolution || ''),
      resolutions: resolutions.map((item) => item.label),
      portrait,
      fullscreen,
      inPageFullscreen,
      width: data.width,
      height: data.height,
      autoNext: readDramaPlayerPrefs().autoNext,
      episodes: data.episodes.map((ep) => ({ videoId: ep.videoId, index: ep.index, needUnlock: ep.needUnlock })),
    };
  }, [data, seriesId, quality, effectiveQuality, portrait, fullscreen, inPageFullscreen, resolutions]);

  const enterInPagePip = useCallback(() => {
    if (pipMode) return;
    // 全剧模式由单个 MSE video 承载连续时间轴，页内浮窗（独立分集播放器）暂不接管。
    if (seriesActiveRef.current) return;
    // 原生画中画（桌面壳窗口 / 浏览器原生视频 PiP）正在播时不叠页内浮窗，避免双播。
    if (nativePipActiveRef.current || videoPipActiveRef.current) return;
    const snap = buildPipSnapshot();
    if (!snap) return;
    // 先停掉主播放器，保证同一时刻只有一个真播放（不双播/双音轨）
    videoRef.current?.pause();
    useDramaPip.getState().setSavedView({ portrait, fullscreen, inPageFullscreen });
    useDramaPip.getState().enterInPage(snap);
    inPagePipEnteredRef.current = true;
  }, [pipMode, buildPipSnapshot, portrait, fullscreen, inPageFullscreen]);

  // 离开短剧页（路由变化/卸载）时收成页内画中画；回到播放页时由浮窗的「回到播放页」接管恢复。
  const enterInPagePipRef = useRef(enterInPagePip);
  enterInPagePipRef.current = enterInPagePip;

  // 浏览器原生视频 PiP（无 goPipOpen 桥时使用）：进入/退出同一份 <video>（getVideoElement），
  // 全剧模式下即主引擎正在播的 MSE video，因此跨集连播与回到主页面的集/进度天然延续。
  const toggleVideoPip = useCallback((unsupportedMessage: string, failureMessage: string) => {
    const video = videoRef.current?.getVideoElement?.() ?? null;
    const supported = !!video
      && typeof video.requestPictureInPicture === 'function'
      && video.disablePictureInPicture !== true;
    const active = !!video && document.pictureInPictureElement === video;
    const action = videoPipToggleAction({ active: active || videoPipActiveRef.current, supported });
    if (action === 'unsupported' || !video) {
      toastError(new Error(unsupportedMessage));
      return;
    }
    if (action === 'exit') {
      if (typeof document.exitPictureInPicture !== 'function') {
        videoPipActiveRef.current = false;
        setVideoPipActive(false);
        return;
      }
      void document.exitPictureInPicture().then(() => {
        videoPipActiveRef.current = false;
        setVideoPipActive(false);
      }).catch(() => {
        videoPipActiveRef.current = false;
        setVideoPipActive(false);
      });
      return;
    }
    void video.requestPictureInPicture().then(() => {
      videoPipActiveRef.current = true;
      setVideoPipActive(true);
    }).catch((err: unknown) => {
      const name = (err as { name?: string } | null)?.name;
      // 用户取消或浏览器策略拒绝（如未获得手势激活）不算失败，不弹报错。
      if (name === 'AbortError' || name === 'NotAllowedError') return;
      toastError(err, failureMessage);
    });
  }, []);

  // 浏览器模式（无 goPipOpen 桥）点播放器「画中画」：走原生视频 PiP（浏览器/系统自带小窗，无标题栏）。
  // 桌面壳（有 goPipOpen 桥）无论分集还是全剧都走 toggleNativePip 的应用自有窗口，不会走到这里。
  const toggleBrowserPip = useCallback(() => {
    if (pipMode) return;
    // 历史返回时若页内浮窗还在覆盖层里，先按浮窗进度交棒回主播放器（保持页内浮窗退出时的交棒语义）。
    if (useDramaPip.getState().mode === 'inpage') {
      const snap = useDramaPip.getState().snapshot;
      if (!snap) return;
      videoRef.current?.pause();
      useDramaPip.getState().backToMain({ ...snap });
      inPagePipEnteredRef.current = false;
      return;
    }
    const video = videoRef.current?.getVideoElement?.() ?? null;
    const mode = pipEntryModeFor(window as unknown as { goPipOpen?: unknown }, video);
    if (mode !== 'video') {
      toastError(new Error('当前浏览器不支持原生视频画中画；桌面版客户端可用无边框原生画中画窗口'));
      return;
    }
    toggleVideoPip(
      '当前浏览器不支持原生视频画中画；桌面版客户端可用无边框原生画中画窗口',
      '打开画中画失败',
    );
  }, [pipMode, toggleVideoPip]);

  // 只在真正离开播放页（本页卸载）时收成页内浮窗；原生窗口/原生视频 PiP 开关导致的依赖变化不能触发。
  useEffect(() => () => {
    if (!shouldEnterInPagePipOnLeave({
      pipMode,
      enteredInPage: inPagePipEnteredRef.current,
      nativeWindowActive: nativePipActiveRef.current,
      videoPipActive: videoPipActiveRef.current,
      mode: useDramaPip.getState().mode,
    })) return;
    enterInPagePipRef.current();
  }, [pipMode]);

  // 回到播放页且浮窗已经交棒（mode 回到 main）时，按快照恢复进度/播放态/全屏与切集。
  // 恢复条件看 store（savedView 只在进页内浮窗时写入），这样页面重新挂载（组件 ref 已重置）也能接住。
  useEffect(() => {
    if (pipMode || pipModeState !== 'main') return;
    const pipSnapshot = useDramaPip.getState().snapshot;
    if (!data || !pipSnapshot || pipSnapshot.seriesId !== seriesId) return;
    const savedView = useDramaPip.getState().savedView;
    if (!savedView) return;
    if (lastRestoredPipSeq === pipSeq) return;
    lastRestoredPipSeq = pipSeq;
    inPagePipEnteredRef.current = false;
    useDramaPip.getState().setSavedView(null);
    // 全剧模式由引擎维护同一 video 的全局进度，不被浮窗快照的分集进度覆盖。
    if (seriesActiveRef.current) return;
    setPortrait(savedView.portrait);
    manualPortraitOverrideRef.current = true;
    setFullscreen(savedView.fullscreen);
    setInPageFullscreen(savedView.inPageFullscreen);
    if (pipSnapshot.videoId && pipSnapshot.videoId !== data.videoId) {
      pendingSeekRef.current = pipSnapshot.time || 0;
      const targetQ = pipSnapshot.quality;
      if (typeof targetQ === 'string' && targetQ !== quality) setQuality(targetQ);
      playEpisodeRef.current(pipSnapshot.videoId);
      return;
    }
    const el = videoRef.current;
    if (!el) return;
    // 浮窗里改过清晰度：带回主播放器时先记下进度再换源，换源完成由 pendingSeek 接回原位置。
    if (typeof pipSnapshot.quality === 'string' && pipSnapshot.quality !== quality) {
      if (pipSnapshot.time > 0 && pendingSeekRef.current == null) pendingSeekRef.current = pipSnapshot.time;
      setQuality(pipSnapshot.quality);
      writeQuality(pipSnapshot.quality);
    }
    if (pipSnapshot.time > 0) el.currentTime = pipSnapshot.time;
    if (pipSnapshot.playing) void el.play().catch(() => undefined);
  }, [pipMode, pipModeState, pipSeq, data, seriesId, fullscreen, inPageFullscreen, quality]);

  // 浮窗交棒回 main（播放页上点画中画按钮退出 / 浮窗「关闭」）后复位标记：
  // 否则在播放页上关闭浮窗（exitPip 清 savedView，恢复 effect 不会跑）后离开页面，收窗会被跳过。
  useEffect(() => {
    if (pipModeState === 'main') inPagePipEnteredRef.current = false;
  }, [pipModeState]);

  // 主播放器在播时持续把最新快照写进 store，方便离开页面那一刻直接带走当前集/进度。
  useEffect(() => {
    if (pipMode || !data) return undefined;
    const tick = () => {
      // 快照只在主播放器是权威（mode === 'main'）时写：进入页内浮窗/原生窗口后由它们自己维护，
      // 主播放器覆盖会冲掉浮窗的切集/进度；页面带着 inpage 状态重新挂载时 ref 标记已重置，必须看 store。
      if (useDramaPip.getState().mode !== 'main') return;
      const snap = buildPipSnapshot();
      if (snap) useDramaPip.getState().setSnapshot(snap);
    };
    tick();
    const t = window.setInterval(tick, 1500);
    return () => window.clearInterval(t);
  }, [pipMode, data?.videoId, buildPipSnapshot]);

  useEffect(() => {
    const host = playerRef.current;
    const stage = stageRef.current;
    if (!hasData || !host || !stage) return;
    mediaController.attach(host, stage);
    return () => {
      mediaController.detach();
      loadedStreamRef.current = '';
    };
  }, [hasData, mediaController]);

  useEffect(() => {
    if (!data) return;
    mediaController.setVideoSize(data.width, data.height);
  }, [data?.width, data?.height, mediaController]);

  useEffect(() => {
    if (!useAccount.getState().ready) return;
    const scope = currentAccountId || 'guest';
    if (accountScopeRef.current === null) {
      accountScopeRef.current = scope;
      return;
    }
    if (accountScopeRef.current === scope) return;
    accountScopeRef.current = scope;
    setQuality(readQuality());
    setDownloadQuality(readQuality());
    setStreamChoice({ videoId: '', quality: '' });
    // 账号切换时清空合集季列表前端缓存，避免把上个账号看到的缺季结果带过来。
    clearDramaSeasonsCache();
    setRetryKey((value) => value + 1);
  }, [currentAccountId]);

  useEffect(() => {
    const videoId = data?.videoId;
    if (!videoId) return;
    setStreamChoice((current) => latchDramaStreamQuality(
      current,
      videoId,
      data?.resolutions,
      quality,
    ));
  }, [data?.videoId]);

  const refreshDownloaded = useCallback(async (videoIds: string[], qualityOverride?: string) => {
    if (!videoIds.length) {
      setDownloaded(new Set());
      return new Set<string>();
    }
    const result = await api.dramaCached(videoIds, qualityOverride ?? downloadQualityRef.current);
    const next = new Set(result.items.filter((item) => item.cached).map((item) => item.videoId));
    // 只更新这批集的状态，保留其它季的已下载标记，避免切季把别的季清空
    setDownloaded((current) => {
      const merged = new Set(current);
      videoIds.forEach((id) => merged.delete(id));
      next.forEach((id) => merged.add(id));
      return merged;
    });
    return next;
  }, []);

  useEffect(() => {
    if (useBookshelf.getState().items.length) return;
    useBookshelf.getState().load().catch(() => undefined);
  }, []);

  useEffect(() => () => {
    prewarmSchedulerRef.current?.reset();
    mediaController.clearPrewarm();
  }, [mediaController]);

  useEffect(() => {
    let alive = true;
    void api.isFullScreen().then((on) => {
      if (!alive) return;
      nativeFullscreenRef.current = on;
      nativeCoordinator.observeNative(on);
      setNativeFullscreen(on);
    }).catch(() => undefined).finally(() => {
      if (alive) setNativeReady(true);
    });
    const off = api.onFullScreenChange((on) => {
      if (!alive) return;
      nativeFullscreenRef.current = on;
      nativeCoordinator.observeNative(on);
      setNativeFullscreen(on);
    });
    return () => {
      alive = false;
      off();
    };
  }, [nativeCoordinator]);

  // 本地全屏会话：首次进入（含窄屏自动全屏）记录进入前原生全屏是否本来就开着；
  // 退出本地全屏时仅归还「本次借用的」原生全屏。
  const prevLocalFullscreenRef = useRef(false);
  useEffect(() => {
    if (!nativeReady) return;
    const was = prevLocalFullscreenRef.current;
    prevLocalFullscreenRef.current = isFullscreen;
    if (isFullscreen && !was && !fullscreenSessionRef.current) {
      fullscreenSessionRef.current = beginLocalFullscreenSession(null, nativeBaseline());
    }
    if (!isFullscreen && was) {
      const session = fullscreenSessionRef.current;
      fullscreenSessionRef.current = null;
      if (shouldReleaseBorrowedNative(session)) void nativeCoordinator.request(false);
    }
  }, [isFullscreen, nativeReady, nativeBaseline, nativeCoordinator]);

  const releaseFullscreenSession = useCallback(() => {
    const session = fullscreenSessionRef.current;
    fullscreenSessionRef.current = null;
    if (shouldReleaseBorrowedNative(session)) {
      void nativeCoordinator.request(false);
    }
  }, [nativeCoordinator]);

  // 播放器全屏：播放器铺满播放页，同时进入窗体全屏；退出时只还原本次借用的窗体全屏。
  const enterPlayerFullscreen = useCallback(async () => {
    fullscreenSessionRef.current = beginLocalFullscreenSession(
      fullscreenSessionRef.current,
      nativeBaseline(),
    );
    // 先落本地状态，再异步借窗体：中途按 Esc/F11 也能立刻退出，不会卡在 await 上
    setInPageFullscreen(false);
    setFullscreen(true);
    // 交给串行队列：若上一次 exit 仍在途，await 返回后会按最新期望补回 enter
    await nativeCoordinator.request(true);
  }, [nativeBaseline, nativeCoordinator]);

  // keepPage：从播放器全屏切到页内全屏，保留铺满播放页，只还原本次借用的窗体全屏。
  const exitPlayerFullscreen = useCallback(async (keepPage = false) => {
    const session = fullscreenSessionRef.current;
    fullscreenSessionRef.current = null;
    if (keepPage) {
      setInPageFullscreen(true);
      setFullscreen(true);
    } else {
      setInPageFullscreen(false);
      setFullscreen(false);
    }
    if (shouldReleaseBorrowedNative(session)) {
      await nativeCoordinator.request(false);
    }
  }, [nativeCoordinator]);

  const togglePlayerFullscreen = useCallback(() => {
    if (fullscreen && !inPageFullscreen) {
      void exitPlayerFullscreen(false);
      return;
    }
    void enterPlayerFullscreen();
  }, [fullscreen, inPageFullscreen, enterPlayerFullscreen, exitPlayerFullscreen]);

  // 页内全屏：只铺满播放页，不切窗体全屏。
  // 短剧模式下点「退出页内全屏」抑制本次自动合成；手动全屏与自动态同源。
  const toggleInPageFullscreen = useCallback(() => {
    if (fullscreen && inPageFullscreen) {
      setFullscreen(false);
      setInPageFullscreen(false);
      if (narrowMode) setNarrowAutoSuppressed(true);
      releaseFullscreenSession();
      return;
    }
    if (!fullscreen && narrowMode && isInPageFullscreen) {
      setFullscreen(false);
      setInPageFullscreen(false);
      setNarrowAutoSuppressed(true);
      releaseFullscreenSession();
      return;
    }
    if (fullscreen) {
      void exitPlayerFullscreen(true);
      return;
    }
    fullscreenSessionRef.current = beginLocalFullscreenSession(
      fullscreenSessionRef.current,
      nativeBaseline(),
    );
    setInPageFullscreen(true);
    setFullscreen(true);
    setNarrowAutoSuppressed(false);
  }, [fullscreen, inPageFullscreen, exitPlayerFullscreen, narrowMode, isInPageFullscreen, releaseFullscreenSession, nativeBaseline]);

  const exitCurrentFullscreen = useCallback(() => {
    if (narrowMode && isInPageFullscreen && !fullscreen) {
      setNarrowAutoSuppressed(true);
      releaseFullscreenSession();
      return;
    }
    if (!fullscreen && !isFullscreen) return;
    if (inPageFullscreen) {
      setFullscreen(false);
      setInPageFullscreen(false);
      if (narrowMode) setNarrowAutoSuppressed(true);
      releaseFullscreenSession();
      return;
    }
    void exitPlayerFullscreen(false);
  }, [fullscreen, inPageFullscreen, exitPlayerFullscreen, narrowMode, isInPageFullscreen, releaseFullscreenSession]);

  // F11 / 右上角热区：本地全屏激活时一次退出本地全屏并归还原生全屏，避免只切原生层
  const exitAllFullscreen = useCallback(() => {
    fullscreenSessionRef.current = null;
    setFullscreen(false);
    setInPageFullscreen(false);
    if (narrowMode) setNarrowAutoSuppressed(true);
    void nativeCoordinator.request(false);
  }, [narrowMode, nativeCoordinator]);

  // 播放页右上角热区：本地全屏时退出本地+窗体全屏；否则只开关窗体全屏。
  const toggleWindowFullscreen = () => {
    if (isFullscreen) {
      exitAllFullscreen();
      return;
    }
    void nativeCoordinator.toggle();
  };

  // 最窄宽度→短剧模式：监听 760px 断点；初始最窄直接命中，拉宽恢复手动布局。
  useEffect(() => {
    const media = window.matchMedia(`(max-width: ${DRAMA_NARROW_MAX_WIDTH}px)`);
    const sync = () => {
      const next = media.matches;
      setNarrowMode(next);
      if (!next) setNarrowAutoSuppressed(false);
    };
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);

  useEffect(() => () => {
    const session = fullscreenSessionRef.current;
    fullscreenSessionRef.current = null;
    if (shouldReleaseBorrowedNative(session)) void nativeCoordinator.request(false);
  }, [nativeCoordinator]);

  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
    };
  }, []);

  // 注册页面级 Esc 协调器：App 统一先问本页；浮层/面板优先，再退本地全屏，最后才轮到 App 退原生全屏。
  useEffect(() => {
    const controller = {
      isLocalFullscreen: () => isFullscreen,
      exitAllFullscreen: () => exitAllFullscreen(),
      handleEscape: (): boolean => {
        if (downloadMode) {
          setDownloadMode(false);
          setDownloadSelected(new Set());
          return true;
        }
        if (mobileMoreOpen) {
          setMobileMoreOpen(false);
          return true;
        }
        if (mobileInfoOpen) {
          setMobileInfoOpen(false);
          return true;
        }
        if (rightCardOpen) {
          setRightCardOpen(false);
          return true;
        }
        if (episodesOpen) {
          setEpisodesOpen(false);
          setShortcutTipsOpen(false);
          setEpisodePanelSeasonId('');
          return true;
        }
        if (hasVisibleFullscreenOverlay(document)) return false;
        if (isFullscreen) {
          exitCurrentFullscreen();
          return true;
        }
        return false;
      },
    };
    return registerPageEscapeController(controller);
  }, [
    downloadMode,
    episodesOpen,
    exitAllFullscreen,
    exitCurrentFullscreen,
    isFullscreen,
    mobileInfoOpen,
    mobileMoreOpen,
    rightCardOpen,
  ]);

  // 退出全屏且不在竖屏模式时收起选集面板；竖屏窗口内仍保留。
  useEffect(() => {
    if (!isFullscreen && !portrait) {
      setEpisodesOpen(false);
      setShortcutTipsOpen(false);
    }
  }, [isFullscreen, portrait]);

  // 进入全屏或切换横竖屏时，侧栏默认跟随视频方向：竖屏两侧都开，横屏两侧都收
  useEffect(() => {
    if (!isFullscreen) return;
    setFullLeftVisible(portrait);
    setFullRightVisible(portrait);
  }, [isFullscreen, portrait]);

  // 全屏（含短剧模式自动全屏）、选集抽屉或移动端浮层打开时隐藏全局热区，避免压住播放器自己的按钮；
  // 普通剧场页保留左上角返回热区（右上全屏热区由 CSS 在剧场页隐藏，播放器自带全屏钮）。
  useEffect(() => {
    if (!isFullscreen && !episodesOpen && !mobileMoreOpen && !mobileInfoOpen && !downloadMode) return undefined;
    document.body.classList.add('drama-immersive');
    return () => document.body.classList.remove('drama-immersive');
  }, [downloadMode, episodesOpen, isFullscreen, mobileInfoOpen, mobileMoreOpen]);

  // 播放器全屏 / 页内全屏（含短剧模式）时整屏画面盖住全局侧栏；单独标记，窄窗下也不能让侧栏折叠浮层穿透上来
  useEffect(() => {
    if (!isFullscreen) return undefined;
    document.body.classList.add('drama-fullscreen');
    return () => document.body.classList.remove('drama-fullscreen');
  }, [isFullscreen]);

  // 离开剧场（横屏 / 全屏 / 下载管理）时收起移动端浮层
  useEffect(() => {
    if (!theater) {
      setMobileMoreOpen(false);
      setMobileInfoOpen(false);
      setRightCardOpen(false);
    }
  }, [theater]);

  // 选集抽屉打开时收起右侧探索卡，避免两层浮层打架
  useEffect(() => {
    if (episodesOpen) setRightCardOpen(false);
  }, [episodesOpen]);

  // 选集面板关闭时退出下载选择；下载任务本身仍在后台继续。浏览季回到当前播放季。
  useEffect(() => {
    if (episodesOpen) return;
    setDownloadMode(false);
    setDownloadSelected(new Set());
    setEpisodePanelSeasonId('');
    setEpisodePanelSeasonError('');
  }, [episodesOpen]);

  // 探索卡：页面够宽收成右缘竖签；不够宽时保持半隐、点击才弹出
  useEffect(() => {
    const media = window.matchMedia('(min-width: 960px)');
    const onChange = () => {
      setAutoExplore(media.matches);
      if (media.matches) setRightCardOpen(false);
      setWideExploreClosed(true);
    };
    onChange();
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    setWideExploreClosed(true);
  }, [seriesId]);

  // 点击弹出的探索卡没有遮罩：点页面其它位置时顺手收回，别的功能照常可点
  useEffect(() => {
    if (!rightCardOpen || (autoExplore && !isFullscreen)) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest('.drama-right-card')) return;
      setRightCardOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [rightCardOpen, autoExplore, isFullscreen]);

  useEffect(() => {
    const videoId = data?.videoId || '';
    likeVideoRef.current = videoId;
    const episode = data?.episodes.find((item) => item.videoId === videoId);
    const override = likeOverrides[videoId];
    setLiked(override ? override.liked : Boolean(episode?.liked));
    setLikeCount(override ? override.count : Number(episode?.diggedCount) || 0);
    setLikeBusy(false);
  }, [data?.seriesId, data?.videoId]);

  useEffect(() => {
    recRequestRef.current += 1;
    recBusyRef.current = false;
    setRecItems([]);
    setRecStatus('idle');
  }, [currentSeriesId]);

  const loadRecommendDramas = useCallback(() => {
    if (!currentSeriesId || recBusyRef.current) return;
    recBusyRef.current = true;
    const requestId = ++recRequestRef.current;
    const seriesId = currentSeriesId;
    setRecStatus('loading');
    api
      .dramaRecommendations(seriesId)
      .then((res) => {
        if (requestId !== recRequestRef.current) return;
        const direct = Array.isArray(res.items)
          ? res.items.filter((item) => item.seriesId && item.seriesId !== seriesId)
          : [];
        setRecItems(direct);
        setRecStatus('done');
        // 详情页推荐格单页只回几部：不足时用短剧热播榜补齐，前端排除当前剧与改编后再取 10 部
        if (direct.length >= 20) return undefined;
        return api
          .rankBoard('drama', 24)
          .then((board) => {
            if (requestId !== recRequestRef.current) return;
            const seen = new Set(direct.map((item) => item.seriesId));
            const extra: DramaRecommendation[] = [];
            for (const book of board.books || []) {
              const sid = book?.seriesId || book?.id;
              if (!book || !sid || sid === seriesId || seen.has(sid)) continue;
              seen.add(sid);
              const score = Number(book.score);
              extra.push({
                seriesId: sid,
                title: book.title,
                cover: book.cover,
                episodeCount: book.episodeCount || 0,
                recText: book.rankScore || '',
                score: Number.isFinite(score) && score > 0 ? score : undefined,
                vertical: book.vertical,
              });
            }
            if (extra.length > 0) setRecItems([...direct, ...extra]);
          })
          .catch(() => undefined);
      })
      .catch(() => {
        if (requestId === recRequestRef.current) setRecStatus('error');
      })
      .finally(() => {
        if (requestId === recRequestRef.current) recBusyRef.current = false;
      });
  }, [currentSeriesId]);

  useEffect(() => {
    if (!theater || !currentSeriesId || recStatus !== 'idle') return;
    loadRecommendDramas();
  }, [theater, currentSeriesId, recStatus, loadRecommendDramas]);

  const applyChromeHidden = useCallback((hidden: boolean) => {
    chromeHiddenRef.current = hidden;
    const main = mainRef.current;
    if (main) main.classList.toggle('chrome-hidden', hidden);
  }, []);

  // 回调 ref：.drama-main 挂载/重挂时同步当前 chrome 显示状态
  const mainRefCallback = useCallback((node: HTMLDivElement | null) => {
    mainRef.current = node;
    if (node) node.classList.toggle('chrome-hidden', chromeHiddenRef.current);
  }, []);

  const wakeChrome = useCallback((soft = false) => {
    if (!theater) return;
    const wasHidden = chromeHiddenRef.current;
    if (wasHidden) applyChromeHidden(false);
    const now = performance.now();
    // pointermove 高频触发：可见时最多 200ms 刷新一次隐藏计时，避免每个指针事件都重设定时器
    if (soft && !wasHidden && now - chromeWakeAtRef.current < 200) return;
    chromeWakeAtRef.current = now;
    window.clearTimeout(chromeTimerRef.current);
    if (episodesOpen || mobileMoreOpen || mobileInfoOpen || playerPanelOpen) {
      chromeTimerRef.current = undefined;
      return;
    }
    // chrome 隐藏时右侧切集条跟控制条一起收（CSS 驱动），这里只管计时。
    chromeTimerRef.current = window.setTimeout(() => {
      chromeTimerRef.current = undefined;
      applyChromeHidden(true);
    }, 3600);
  }, [theater, episodesOpen, mobileMoreOpen, mobileInfoOpen, playerPanelOpen, applyChromeHidden]);

  const hideChrome = useCallback((event?: { pointerType?: string }) => {
    if (event?.pointerType === 'touch') return;
    if (!theater || episodesOpen || mobileMoreOpen || mobileInfoOpen || playerPanelOpen) return;
    window.clearTimeout(chromeTimerRef.current);
    chromeTimerRef.current = undefined;
    applyChromeHidden(true);
  }, [theater, episodesOpen, mobileMoreOpen, mobileInfoOpen, playerPanelOpen, applyChromeHidden]);

  // 全屏侧栏操作也唤醒 chrome 与控制条计时（pointermove 同样限频）
  const wakeFullscreenSide = useCallback((soft = false) => {
    if (!isFullscreen) return;
    wakeChrome(soft);
    const now = performance.now();
    if (soft && now - controlsWakeAtRef.current < 200) return;
    controlsWakeAtRef.current = now;
    window.dispatchEvent(new Event('drama-controls-wake'));
  }, [isFullscreen, wakeChrome]);

  // 播放页同样响应背景的指针动效：光斑跟随指针，封面底图轻微视差
  useEffect(() => {
    if (backgroundMotion === 'none') return undefined;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return undefined;
    let raf = 0;
    let pointerX = window.innerWidth / 2;
    let pointerY = window.innerHeight / 2;
    const reset = () => {
      if (raf) {
        window.cancelAnimationFrame(raf);
        raf = 0;
      }
      if (pointerGlowRef.current) pointerGlowRef.current.style.opacity = '0';
      if (parallaxRef.current) {
        parallaxRef.current.style.transform = 'translate3d(0%, 0%, 0) scale(1.06)';
      }
    };
    const paint = () => {
      raf = 0;
      const response = backgroundPointerResponse(
        { motion: backgroundMotion, speed: backgroundSpeed },
        { x: pointerX, y: pointerY },
        { width: window.innerWidth, height: window.innerHeight },
      );
      const glow = pointerGlowRef.current;
      if (glow) {
        glow.style.transform = `translate3d(${Math.round(response.glowX - 310)}px, ${Math.round(response.glowY - 310)}px, 0)`;
        glow.style.opacity = String(response.glowOpacity);
      }
      // 只改独立图层自己的 transform，不再写页面根部 CSS 变量导致整棵 DOM 树逐帧重算样式。
      const parallax = parallaxRef.current;
      if (parallax) {
        parallax.style.transform = `translate3d(${response.translateX}%, ${response.translateY}%, 0) scale(1.06)`;
      }
    };
    const onMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      pointerX = event.clientX;
      pointerY = event.clientY;
      if (!raf) raf = window.requestAnimationFrame(paint);
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    document.documentElement.addEventListener('mouseleave', reset);
    return () => {
      window.removeEventListener('pointermove', onMove);
      document.documentElement.removeEventListener('mouseleave', reset);
      reset();
    };
  }, [backgroundMotion, backgroundSpeed]);

  // 首次进入剧场/首集就绪时亮出一次浮层，停手 4 秒多再收起
  useEffect(() => {
    if (!theater || !data?.videoId || chromeBootedRef.current) return undefined;
    chromeBootedRef.current = true;
    if (quietOverlayRef.current) {
      quietOverlayRef.current = false;
      return undefined;
    }
    wakeChrome();
    return undefined;
  }, [theater, data?.videoId, wakeChrome]);



  // 用户主动打开再关掉浮层时亮出控制条；若面板是因切集而关闭，则保持沉浸不调起进度条
  useEffect(() => {
    const anyOpen = episodesOpen || mobileMoreOpen || mobileInfoOpen || playerPanelOpen;
    const wasOpen = overlayOpenRef.current;
    overlayOpenRef.current = anyOpen;
    if (anyOpen) {
      quietOverlayRef.current = false;
      return undefined;
    }
    if (!wasOpen || switching || preparing || quietOverlayRef.current) return undefined;
    wakeChrome();
    return undefined;
  }, [episodesOpen, mobileMoreOpen, mobileInfoOpen, playerPanelOpen, switching, preparing, wakeChrome]);

  // 进入全屏（含短剧模式自动全屏）/ 全屏内切换横竖屏时立刻亮出控制栏和侧栏（不等鼠标移动）；
  // 用 ref 存最新的 wakeChrome，避免打开/关闭选集面板改变了回调身份又把控制条唤醒
  const wakeChromeRef = useRef(wakeChrome);
  wakeChromeRef.current = wakeChrome;
  useEffect(() => {
    if (!isFullscreen) return undefined;
    wakeChromeRef.current();
    window.dispatchEvent(new Event('drama-controls-wake'));
    return undefined;
  }, [isFullscreen, portrait]);

  // 全屏横屏下简/探是浮层抽屉：点击抽屉和简/探开关以外的区域收起，避免挡住播放器后无法关闭
  useEffect(() => {
    if (!isFullscreen || portrait || !(fullLeftVisible || fullRightVisible)) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest('.drama-left-group, .drama-right-card, .drama-controls-top, .drama-inplayer-eps, .drama-player')) return;
      setFullLeftVisible(false);
      setFullRightVisible(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [isFullscreen, portrait, fullLeftVisible, fullRightVisible]);

  // 打开页面：先挑上次看的那一集，没有就让后端挑第一集能看的
  useEffect(() => {
    let cancelled = false;
    prewarmSchedulerRef.current?.reset();
    const forceFirst = autoFirstSeriesRef.current === seriesId;
    autoFirstSeriesRef.current = '';
    // 选集面板点别季集：用它指定的那一集，不要回落到本季上次进度
    const navEpisode = pendingNavEpisodeRef.current;
    pendingNavEpisodeRef.current = '';
    const pipNav = pipMode ? pipNavTargetRef.current : null;
    const matchedNav = pipNav && pipNav.seriesId === seriesId ? pipNav : null;
    if (matchedNav) pipNavTargetRef.current = null;
    const pipTarget = pipMode
      ? (matchedNav
        ? { videoId: matchedNav.videoId, time: matchedNav.time, quality: pipBoot?.quality || '' }
        : {
          videoId: forceFirst ? '' : (pipBoot?.videoId || ''),
          time: forceFirst ? 0 : (pipBoot?.time || 0),
          quality: pipBoot?.quality || '',
        })
      : null;
    const saved: Progress | null = pipMode
      ? (pipTarget?.videoId
        ? { videoId: pipTarget.videoId, index: 1, time: pipTarget.time }
        : null)
      : navEpisode
        ? { videoId: navEpisode, index: 1, time: 0 }
        : (forceFirst ? null : readProgress(seriesId));
    const bootQuality = pipMode ? (pipTarget?.quality || readQuality()) : readQuality();
    savedRef.current = saved;
    if (pipMode && pipTarget) {
      pendingSeekRef.current = pipTarget.time > 0 ? pipTarget.time : null;
    }
    setLoading(true);
    setError('');
    playRequestSeqRef.current += 1;
    pendingSwitchRef.current = null;
    switchBaseDataRef.current = null;
    setStreamChoice({ videoId: '', quality: '' });
    setQualityLoading(false);
    setQualityError('');
    const orientation = readDramaPlayerPrefs().orientation;
    orientationRef.current = orientation;
    manualPortraitOverrideRef.current = false;
    setPortrait(resolveDramaOrientationPortrait(orientation, 0, 0));
    setDownloadMode(false);
    setDownloadSelected(new Set());
    setEpisodePanelSeasonId('');
    setEpisodePanelSeasonsData({});
    setEpisodePanelSeasonLoadingId('');
    setEpisodePanelSeasonError('');
    setDownloaded(new Set());
    setCommentOpen(false);
    setEpisodesOpen(false);
    setShortcutTipsOpen(false);
    setEpCommentCount(null);
    setSeriesCommentCount(null);
    setNovelMap(null);
    setNovelChapters([]);
    const requestedVideo = pipMode
      ? (pipTarget?.videoId || navEpisode || '')
      : (navEpisode || saved?.videoId || '');
    const loadPlay = (videoId: string) => (offlineMode
      ? api.offlineDramaPlay(seriesId, videoId, bootQuality)
      : api.dramaPlay(seriesId, videoId, bootQuality));
    loadPlay(requestedVideo)
      .catch((err: Error) => {
        // 离线入口或断网启动时，上次进度可能停在未下载集；退回从已缓存的第一集打开。
        if (offlineMode) {
          if (!requestedVideo) throw err;
          return api.offlineDramaPlay(seriesId, '', bootQuality);
        }
        if (!saved?.videoId || !/离线缓存/.test(String(err?.message || ''))) throw err;
        return api.dramaPlay(seriesId, '', bootQuality);
      })
      .then((res) => {
        if (cancelled) return;
        setPreparing(true);
        setData(res);
        const jobQuality = useDramaDownloads.getState().jobs[seriesId]?.quality || '';
        const initialQuality = jobQuality
          || pickDramaQuality(res.resolutions, downloadPreferenceRef.current)
          || res.defaultResolution
          || '';
        void refreshDownloaded(
          res.episodes.map((episode) => episode.videoId),
          initialQuality,
        ).catch(() => undefined);
        if (!manualPortraitOverrideRef.current) {
          // metadata 就绪前先用响应宽高临时判定，真实 <video> 宽高到达后再校准。
          setPortrait(resolveDramaOrientationPortrait(orientationRef.current, res.width, res.height));
        }
      })
      .catch((e: Error) => {
        if (!cancelled) {
          setData(null);
          setError(humanizeError(e, '打不开这部剧'));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [offlineMode, refreshDownloaded, seriesId, retryKey]);

  // 顶部「评 xxx」只取 total，count=1 足够，不拉整页评论。
  useEffect(() => {
    const videoId = data?.videoId || '';
    setEpCommentCount(null);
    if (!videoId) return;
    let alive = true;
    api
      .dramaCommentFeed(videoId, 'ep', 1, '')
      .then((res) => {
        if (!alive) return;
        const page = parseDramaCommentPage(res, 1);
        setEpCommentCount(Math.max(0, page.total));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [data?.videoId]);

  useEffect(() => {
    setSeriesCommentCount(null);
    if (!seriesKey) return;
    let alive = true;
    api
      .dramaCommentFeed(seriesKey, 'series', 1, '')
      .then((res) => {
        if (!alive) return;
        const page = parseDramaCommentPage(res, 1);
        setSeriesCommentCount(Math.max(0, page.total));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [seriesKey]);

  // 打开选集面板/切回正在播放的那一季时，把当前集滚到列表中间
  useEffect(() => {
    if (!episodesOpen || browsingSeasonId !== currentSeriesId) return;
    const timer = window.setTimeout(() => {
      const active = fsActiveEpRef.current;
      const scroller = active?.closest('.drama-fs-grid') as HTMLElement | null;
      if (!active || !scroller) return;
      const activeRect = active.getBoundingClientRect();
      const scrollerRect = scroller.getBoundingClientRect();
      const delta = (activeRect.top + activeRect.height / 2) - (scrollerRect.top + scrollerRect.height / 2);
      scroller.scrollTop = Math.max(0, scroller.scrollTop + delta);
    }, 60);
    return () => window.clearTimeout(timer);
  }, [episodesOpen, data?.index, data?.videoId, browsingSeasonId, currentSeriesId]);

  // 已缓存/旧缓存可能只有本地成品没有清晰度侧车；联网时按需补一次可选档位，
  // 拉到后直接合并到当前播放数据，用户不用退回设置页才能换画质。
  useEffect(() => {
    const videoId = data?.videoId;
    if (!videoId) {
      setQualityLoading(false);
      setQualityError('');
      return;
    }
    if ((data?.resolutions?.length || 0) > 0) {
      setQualityLoading(false);
      setQualityError('');
      return;
    }
    let alive = true;
    setQualityLoading(true);
    setQualityError('');
    api.dramaResolutions(videoId)
      .then((result) => {
        if (!alive) return;
        const list = Array.isArray(result?.resolutions) ? result.resolutions : [];
        if (!list.length) return;
        setData((current) => (
          current && current.videoId === videoId
            ? {
                ...current,
                resolutions: list,
                defaultResolution: result.defaultResolution || current.defaultResolution,
              }
            : current
        ));
      })
      .catch(() => {
        if (alive) setQualityError('暂未获取到其他清晰度，可直接播放当前片源');
      })
      .finally(() => {
        if (alive) setQualityLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [data?.videoId, data?.resolutions?.length, qualityRetryKey]);

  useEffect(() => {
    if (!data) return;
    openSidebarTab({
      bookId: seriesKey,
      title: data.title || '短剧',
      cover: data.cover,
      kind: 'drama',
      href: `/drama/${seriesKey}`,
    });
  }, [data?.seriesId, data?.title, data?.cover, seriesKey, openSidebarTab]);

  const downloadedIdsKey = [
    downloadJob?.downloadedIds.join(',') || '',
    panelDownloadJobBySeason?.downloadedIds.join(',') || '',
  ].filter(Boolean).join('|');
  useEffect(() => {
    if (!downloadedIdsKey) return;
    const ids = downloadedIdsKey.split(/[|,]/).filter(Boolean);
    setDownloaded((current) => {
      const next = new Set(current);
      ids.forEach((id) => next.add(id));
      return next;
    });
  }, [downloadedIdsKey]);

  useEffect(() => {
    const videoId = data?.videoId;
    setCachedQualities(new Set());
    setCachedAny(false);
    if (!videoId) return;
    let alive = true;
    const labels = resolutionKey ? resolutionKey.split('\u0001') : [];
    if (!labels.length) {
      void api.dramaCached([videoId])
        .then((result) => {
          if (alive) setCachedAny(result.items.some((item) => item.videoId === videoId && item.cached));
        })
        .catch(() => undefined);
      return () => {
        alive = false;
      };
    }
    void Promise.all(labels.map(async (label) => {
      const result = await api.dramaCached([videoId], label).catch(() => ({ items: [] }));
      return result.items.some((item) => item.videoId === videoId && item.cached) ? label : '';
    })).then((values) => {
      if (!alive) return;
      const next = new Set(values.filter(Boolean));
      setCachedQualities(next);
      setCachedAny(next.size > 0);
    }).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [data?.videoId, downloadJob?.state, panelDownloadJobBySeason?.state, downloadedIdsKey, preparing, resolutionKey]);

  useEffect(() => {
    if (!data || !panelDownloadJobBySeason) return;
    if (panelDownloadJobBySeason.state === 'done' || panelDownloadJobBySeason.state === 'error' || panelDownloadJobBySeason.state === 'canceled') {
      const ids = browsingEpisodes.length
        ? browsingEpisodes.map((episode) => episode.videoId)
        : (browsingSeasonId === currentSeriesId ? data.episodes.map((episode) => episode.videoId) : []);
      if (!ids.length) return;
      void refreshDownloaded(
        ids,
        panelDownloadJobBySeason.quality || chosenDownloadQuality,
      ).catch(() => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preferredDownloadQuality, data?.seriesId, panelDownloadJobBySeason?.quality, panelDownloadJobBySeason?.state, refreshDownloaded, browsingSeasonData?.episodes, browsingSeasonId, currentSeriesId]);

  // 选集面板自己滚，切集后把当前集滚回可见区域
  useEffect(() => {
    const active = activeEpRef.current;
    const scroller = active?.closest('.drama-ep-grid') as HTMLElement | null;
    if (!active || !scroller) return;
    const activeRect = active.getBoundingClientRect();
    const scrollerRect = scroller.getBoundingClientRect();
    const padding = 6;
    if (activeRect.top < scrollerRect.top + padding) {
      scroller.scrollTop -= scrollerRect.top + padding - activeRect.top;
    } else if (activeRect.bottom > scrollerRect.bottom - padding) {
      scroller.scrollTop += activeRect.bottom - scrollerRect.bottom + padding;
    }
  }, [data?.index, data?.videoId, theater]);

  const persistWatchTarget = useCallback((videoId: string, index: number, time: number, force = false) => {
    if (!data || !videoId) return;
    const now = Date.now();
    if (!force && now - lastSave.current < 3000) return;
    lastSave.current = now;
    const totalCount = data.episodeCount || data.episodes.length;
    writeProgress(seriesId, { videoId, index, time });
    rememberDramaWatch({
      seriesId,
      title: data.title,
      cover: data.cover,
      intro: data.intro,
      index,
      total: totalCount,
      videoId,
      time,
    });
    if (useBookshelf.getState().isInShelf(seriesId)) {
      void useBookshelf.getState().updateProgress(
        seriesId,
        videoId,
        `第${index}集`,
        index - 1,
        totalCount,
      ).catch(() => undefined);
    }
    if (!loggedIn) return;
    // 云端 12 秒一次；暂停/切集/播完这类节点用 force 立即上报
    if (!force && now - lastCloudSave.current < 12000) return;
    lastCloudSave.current = now;
    const episodes = data.episodes || [];
    const currentDuration =
      Number(episodes.find((episode) => episode.videoId === videoId)?.duration) ||
      Number(videoRef.current?.duration) ||
      0;
    const before = episodes
      .filter((episode) => episode.index < index)
      .reduce((sum, episode) => sum + (Number(episode.duration) || 0), 0);
    const all = episodes.reduce((sum, episode) => sum + (Number(episode.duration) || 0), 0);
    const totalSec =
      all || currentDuration * Math.max(1, totalCount);
    api
      .updateVideoCloudProgress(
        seriesId,
        videoId,
        index,
        Math.round(time * 1000),
        Math.round((before + time) * 1000),
        Math.round(totalSec * 1000),
        totalCount,
      )
      .catch(() => undefined);
  }, [data, seriesId, loggedIn]);

  const persistWatch = useCallback((time: number, force = false) => {
    if (!data) return;
    persistWatchTarget(data.videoId, data.index, time, force);
  }, [data, persistWatchTarget]);

  /**
   * 全剧模式统一切集入口：
   * - 桌面独立画中画窗口激活时，主窗不驱动隐藏引擎改集，而是把 episode 指令发给画中画窗口；
   * - 其余情况交给全剧引擎 seekEpisode，并把异常转成可读错误（避免 unhandledrejection）；
   * - lockMode='reject' 时锁集由调用方提示，以免无解锁弹窗的路径静默失败。
   */
  const seekSeriesEpisode = useCallback((videoId: string, opts?: { localSec?: number; lockMode?: 'reject' | 'engine' }) => {
    const current = dataRef.current;
    const engine = seriesEngineRef.current;
    if (!videoId || !current || !engine) return;
    const target = (current.episodes || []).find((item) => item.videoId === videoId);
    if (!target) return;
    const nativeSeriesPip = !pipMode && nativePipActiveRef.current;
    if (target.needUnlock && (opts?.lockMode === 'reject' || nativeSeriesPip)) {
      const message = '这一集需要在官方 App 解锁后才能继续观看';
      if (pipMode) setSeriesError(message);
      else setError(message);
      return;
    }
    if (pipMode) setSeriesError('');
    else setError('');
    if (nativeSeriesPip) {
      pipSyncFromPipRef.current = false;
      pipPendingTargetRef.current = { videoId, at: Date.now(), source: 'main' };
      (window as unknown as { goPipCommand?: (payload: string) => void }).goPipCommand?.(
        JSON.stringify({ type: 'episode', videoId, time: opts?.localSec ?? 0 }),
      );
      return;
    }
    const fail = (err: unknown) => setSeriesError(humanizeError(err, '全剧跳转失败'));
    void engine.seekEpisode(videoId, opts?.localSec ?? 0).catch(fail);
  }, [pipMode]);

  // 换集：重新要一次播放地址（每次地址都不同，过期也不怕）
  const playEpisode = useCallback(
    (videoId: string) => {
      const current = dataRef.current;
      if (!videoId || !current) return;
      // 全剧模式：任何“切集”都变成在全剧时间轴上 seek 到该集起点，不销毁播放器。
      if (seriesActiveRef.current && seriesEngineRef.current) {
        seekSeriesEpisode(videoId, { localSec: 0, lockMode: 'reject' });
        return;
      }
      // 已经在目标集（含乐观切集已生效）时不再重复触发 load。
      if (videoId === current.videoId) return;
      const targetEpisode = (current.episodes || []).find((item) => item.videoId === videoId);
      if (targetEpisode?.needUnlock) {
        setError('这一集要解锁才能看');
        return;
      }
      const fromPip = pipSyncFromPipRef.current;
      if (fromPip) {
        pipSyncFromPipRef.current = false;
      } else if (!pipMode && nativePipActiveRef.current) {
        pipPendingTargetRef.current = { videoId, at: Date.now(), source: 'main' };
        (window as unknown as { goPipCommand?: (payload: string) => void }).goPipCommand?.(
          JSON.stringify({ type: 'episode', videoId }),
        );
      }
      const v = videoRef.current;
      if (v) persistWatch(v.currentTime, true);
      const episodes = current.episodes || [];
      const fromPos = episodes.findIndex((item) => item.videoId === current.videoId);
      const toPos = episodes.findIndex((item) => item.videoId === videoId);
      const slideDirection = fromPos >= 0 && toPos >= 0 && toPos < fromPos ? 'down' : 'up';
      watchTick.current = 0;
      // 切集属于沉浸观看过程：收起进度条/控制栏，等用户主动移动指针或按键再唤出
      quietOverlayRef.current = true;
      window.clearTimeout(chromeTimerRef.current);
      chromeTimerRef.current = undefined;
      applyChromeHidden(true);
      setError('');
      setVideoError('');
      const requestSeq = ++playRequestSeqRef.current;
      pendingSwitchRef.current = { seq: requestSeq, videoId };
      if (!switchBaseDataRef.current) switchBaseDataRef.current = current;
      const lockedQuality = effectiveQuality;
      savedRef.current = null; // 换集不续播，从头放
      setUseBackup(false);
      setPreparing(true);
      setPrewarmReadySource('');
      mediaController.setSlideDirection(slideDirection);
      // 立即把播放目标切到目标集并触发 /drama-stream 加载，不再干等缓存查询与 dramaPlay RPC。
      setStreamChoice({ videoId, quality: lockedQuality });
      const optimistic = applyOptimisticEpisodeData(current, videoId, lockedQuality, online);
      dataRef.current = optimistic;
      setData(optimistic);
      // 换源已立即发起，遮罩交给 preparing 与真实准备进度，不再被 WS RPC 拖住。
      setSwitching(false);
      const stillCurrent = () => (
        requestSeq === playRequestSeqRef.current
        && pendingSwitchRef.current?.seq === requestSeq
        && isCurrentEpisodeSwitch(requestSeq, playRequestSeqRef.current, videoId, dataRef.current?.videoId || '')
      );
      void (async () => {
        try {
          // 本地已有成品时直接换源，断网也能切集，不必再问网关要播放地址。
          const checked = await api.dramaCached([videoId], lockedQuality).catch(() => ({ items: [] }));
          const cached = checked.items.some((item) => item.videoId === videoId && item.cached);
          if (!stillCurrent()) return;
          if (cached) {
            switchBaseDataRef.current = null;
            pendingSwitchRef.current = null;
            return;
          }
          const res = await api.dramaPlay(seriesId, videoId, lockedQuality);
          if (!stillCurrent()) return;
          switchBaseDataRef.current = null;
          pendingSwitchRef.current = null;
          // 只合并分集/清晰度元数据，保持当前 videoId 与锁定的流地址不变，不触发第二次 load。
          setData((prev) => mergeEpisodeMetadata(prev, videoId, res));
        } catch (e) {
          if (!stillCurrent()) return;
          const base = switchBaseDataRef.current;
          switchBaseDataRef.current = null;
          pendingSwitchRef.current = null;
          if (base) {
            dataRef.current = base;
            setData(base);
          }
          setPreparing(false);
          setError(humanizeError(e as Error, '换集失败'));
        }
      })();
    },
    [applyChromeHidden, effectiveQuality, mediaController, online, persistWatch, pipMode, seekSeriesEpisode, seriesId],
  );

  // 当前季播完：保存上一季进度，切到系列里的下一季第一集。
  // 只认分集表里的最后一集，避免缓冲重播尾段误触发 ended 就提前跳季。
  const goNextSeason = useCallback(() => {
    const nextId = nextSeason?.seriesId || '';
    if (!nextId || nextId === seriesId) return false;
    const episodes = data?.episodes || [];
    const current = episodes.find((episode) => episode.videoId === data?.videoId);
    if (!episodes.length || !current) return false;
    if (episodes.some((episode) => episode.index > current.index)) return false;
    const seriesState = seriesActiveRef.current ? seriesStateRef.current : null;
    if (seriesState) {
      persistWatchTarget(seriesState.episodeVideoId, seriesState.episodeNumber, seriesState.episodeDuration || seriesState.localTime, true);
    } else {
      const v = videoRef.current;
      if (v) persistWatch(v.currentTime, true);
    }
    autoFirstSeriesRef.current = nextId;
    nav(`/drama/${encodeURIComponent(nextId)}`);
    return true;
  }, [data?.episodes, data?.videoId, nav, nextSeason, persistWatch, persistWatchTarget, seriesId]);

  // 全剧无缝模式：销毁引擎并（可选）回到分集播放器，保留当前集与集内进度。
  const stopSeriesMode = useCallback((opts?: {
    resumeEpisode?: boolean;
    targetVideoId?: string;
    targetTime?: number;
  }) => {
    const engine = seriesEngineRef.current;
    const state = seriesStateRef.current;
    seriesEngineRef.current = null;
    seriesEngineSeriesRef.current = '';
    seriesEngineQualityRef.current = '';
    seriesActiveRef.current = false;
    seriesStateRef.current = null;
    seriesStateSnapshotRef.current = null;
    setSeriesActive(false);
    setSeriesState(null);
    setSeriesUnlockIndex(null);
    setSeriesError('');
    if (engine) {
      try { engine.dispose(); } catch { /* ignore */ }
    }
    mediaController.releaseExternalVideo();
    if (!opts?.resumeEpisode) return;
    const cur = dataRef.current;
    if (!cur) return;
    const allEpisodes = cur.episodes || [];
    let videoId = opts.targetVideoId || state?.episodeVideoId || cur.videoId;
    let target = allEpisodes.find((ep) => ep.videoId === videoId);
    let localTime = Math.max(0, opts.targetTime ?? state?.localTime ?? 0);
    if (!videoId || !target || target.needUnlock) {
      // 停在未解锁集时回退到上一个已解锁集末尾，避免切回分集后无源可放。
      const pos = allEpisodes.findIndex((ep) => ep.videoId === videoId);
      let fallback: (typeof allEpisodes)[number] | undefined;
      for (let i = (pos >= 0 ? pos - 1 : allEpisodes.length - 1); i >= 0; i -= 1) {
        if (!allEpisodes[i].needUnlock) { fallback = allEpisodes[i]; break; }
      }
      if (!fallback) return;
      videoId = fallback.videoId;
      target = fallback;
      localTime = Math.max(0, Number(fallback.duration) || 0);
    }
    pendingSeekRef.current = localTime > 0.05 ? localTime : null;
    resumeSeekPendingRef.current = pendingSeekRef.current != null;
    savedRef.current = null;
    watchTick.current = 0;
    if (cur.videoId !== videoId) {
      const next = applyOptimisticEpisodeData(cur, videoId, playbackQuality, online);
      dataRef.current = next;
      setData(next);
    }
    loadedStreamRef.current = '';
    setPreparing(true);
    setVideoError('');
    setSeriesReloadNonce((value) => value + 1);
  }, [mediaController, playbackQuality, online]);

  // 全剧无缝模式：以当前季全部分集初始化引擎，从 startGlobal（默认当前集+集内进度）起播。
  const startSeriesMode = useCallback((opts?: { startGlobal?: number; quality?: string; autoPlay?: boolean }) => {
    const cur = dataRef.current;
    if (!cur) return;
    const episodes = toSeriesEpisodes(cur);
    if (!episodes.length) return;
    const timeline = buildSeriesTimeline(episodes);
    const quality = opts?.quality ?? playbackQuality ?? effectiveQuality ?? '';
    let startGlobal = opts?.startGlobal;
    if (startGlobal == null) {
      const idx = timeline.episodes.findIndex((ep) => ep.videoId === cur.videoId);
      const el = videoRef.current?.getVideoElement?.() ?? null;
      const live = el && Number.isFinite(el.currentTime) ? Math.max(0, el.currentTime) : 0;
      const saved = savedRef.current;
      const savedIdx = saved ? timeline.episodes.findIndex((ep) => ep.videoId === saved.videoId) : -1;
      const savedTime = saved && savedIdx >= 0 ? Math.max(0, saved.time || 0) : 0;
      const savedDuration = savedIdx >= 0 ? (timeline.episodes[savedIdx].duration || 0) : 0;
      const savedUsable = !!(saved && savedIdx >= 0 && savedTime > 3
        && (savedDuration <= 0 || savedTime < savedDuration - 3));
      if (idx >= 0 && live > 0.05) {
        startGlobal = timeline.episodes[idx].start + live;
      } else if (savedUsable && savedIdx >= 0) {
        startGlobal = timeline.episodes[savedIdx].start + savedTime;
      } else if (idx >= 0) {
        startGlobal = timeline.episodes[idx].start + live;
      } else {
        startGlobal = 0;
      }
    }
    const old = seriesEngineRef.current;
    if (old) {
      seriesEngineRef.current = null;
      seriesEngineQualityRef.current = '';
      try { old.dispose(); } catch { /* ignore */ }
    }
    const targetSeries = cur.seriesId || seriesId;
    seriesActiveRef.current = true;
    seriesEngineSeriesRef.current = targetSeries;
    setSeriesActive(true);
    setSeriesUnlockIndex(null);
    setSeriesError('');
    setError('');
    setVideoError('');
    setPreparing(false);
    setSwitching(false);
    setWasmProgress(null);
    prewarmSchedulerRef.current?.reset();
    // 保留同一 tick 刚由 stopSeriesMode({ resumeEpisode: true }) 写入的续播目标；
    // 其余（分集模式遗留的换源 seek）清掉，防止旧集进度串进新状态。
    if (!resumeSeekPendingRef.current) pendingSeekRef.current = null;
    loadedStreamRef.current = '';
    const video = mediaController.takeOverExternalVideo();
    if (!video) {
      seriesActiveRef.current = false;
      seriesEngineSeriesRef.current = '';
      seriesEngineQualityRef.current = '';
      setSeriesActive(false);
      setSeriesError('全剧模式初始化失败：播放器未就绪');
      return;
    }
    const engine: DramaSeriesEngine = new DramaSeriesEngine({
      video,
      episodes,
      seriesId: targetSeries,
      quality,
      hevc: nativeHevcPlaybackSupported(),
      startTime: Math.max(0, startGlobal),
      autoPlay: opts?.autoPlay !== false,
      // 传 getter：用户在全剧播放中途调倍速后，跨集/换源重新应用的是最新倍速而不是建引擎时的旧值。
      playbackRate: () => mediaController.playbackRate,
      // 每次新建流式转码 feeder/worker 时读取最新设置，当前会话不中断，下次起播/换集生效。
      getTranscodePlan: resolveCurrentDramaTranscodePlan,
      onState: (state) => {
        if (seriesEngineRef.current !== engine) return;
        seriesStateRef.current = state;
        const prev = seriesStateSnapshotRef.current;
        if (!prev
          || prev.episodeIndex !== state.episodeIndex
          || prev.unlockIndex !== state.unlockIndex
          || prev.playing !== state.playing
          || prev.ended !== state.ended
          || prev.buffering !== state.buffering
          || Math.abs(prev.duration - state.duration) > 0.05
          || Math.abs(prev.globalTime - state.globalTime) >= 0.25) {
          seriesStateSnapshotRef.current = state;
          setSeriesState(state);
        }
        setSeriesUnlockIndex((prevUnlock) => (prevUnlock === state.unlockIndex ? prevUnlock : state.unlockIndex));
      },
      onEpisodeChange: (_episodeIndex, ep) => {
        if (seriesEngineRef.current !== engine) return;
        const latest = dataRef.current;
        if (!latest || latest.videoId === ep.videoId) return;
        const next = applyOptimisticEpisodeData(latest, ep.videoId, quality, online);
        dataRef.current = next;
        setData(next);
      },
      onNeedUnlock: (episodeIndex) => {
        if (seriesEngineRef.current !== engine) return;
        setSeriesUnlockIndex(episodeIndex);
      },
      onEnded: () => {
        if (seriesEngineRef.current !== engine) return;
        const state = seriesStateRef.current;
        if (state) persistWatchTarget(state.episodeVideoId, state.episodeNumber, state.episodeDuration || state.localTime, true);
      },
      onError: (error) => {
        if (seriesEngineRef.current !== engine) return;
        setSeriesError(humanizeError(error, '全剧播放出错'));
      },
      onRecovered: () => {
        if (seriesEngineRef.current !== engine) return;
        setSeriesError('');
      },
    });
    seriesEngineRef.current = engine;
    seriesEngineQualityRef.current = quality;
    void engine.start().catch((error) => {
      if (seriesEngineRef.current !== engine) return;
      if (error && (error as { name?: string }).name === 'AbortError') return;
      setSeriesError(humanizeError(error as Error, '全剧起播失败'));
    });
  }, [mediaController, playbackQuality, effectiveQuality, seriesId, online, persistWatchTarget]);

  const handleTogglePlayMode = useCallback(() => {
    const next: DramaPlayMode = playMode === 'series' ? 'episode' : 'series';
    if (next === 'series' && !offlineMode) {
      const cur = dataRef.current;
      const total = cur?.episodes.length ?? 0;
      if (shouldHintOnlineSeriesOffline(offlineMode, !!cur?.offline, downloaded.size, total)) {
        toastInfo('在线全剧如在新集开头卡顿，可先整季离线下载，再从「离线内容」卡片的「离线全剧」进入');
      }
    }
    patchDramaPlayerPrefs({ playMode: next });
    setPlayMode(next);
  }, [downloaded.size, offlineMode, playMode]);

  // 全剧模式进度上报：停在未解锁集边界时，进度记在上一集末尾，不写到未解锁集上。
  const persistSeriesWatch = useCallback((force = false) => {
    const series = seriesStateRef.current;
    if (!series) return;
    const eps = toSeriesEpisodes(dataRef.current);
    const locked = series.unlockIndex != null;
    const epIdx = locked ? Math.max(0, series.unlockIndex! - 1) : series.episodeIndex;
    const ep = eps[epIdx];
    if (!ep) return;
    const time = locked ? (ep.duration || series.localTime) : series.localTime;
    persistWatchTarget(ep.videoId, ep.index, time, force);
  }, [persistWatchTarget]);

  // 全剧模式开关：切换时保留当前集与集内进度无缝衔接；首屏若偏好为全剧则按进度自动进入。
  useEffect(() => {
    if (!data) {
      if (seriesActiveRef.current) stopSeriesMode();
      return;
    }
    const curSeries = data.seriesId || seriesId;
    if (pipMode) {
      // 独立画中画窗口只有带全剧标记时才接管全剧引擎；普通分集画中画保持原行为。
      if (!pipBoot?.seriesMode) return;
      if (!seriesActiveRef.current || seriesEngineSeriesRef.current !== curSeries) {
        if (seriesActiveRef.current) stopSeriesMode();
        const timeline = buildSeriesTimeline(toSeriesEpisodes(data));
        const idx = pipBoot.videoId ? timeline.episodes.findIndex((ep) => ep.videoId === pipBoot.videoId) : -1;
        const startGlobal = pipBoot.globalTime != null
          ? pipBoot.globalTime
          : (idx >= 0 ? timeline.episodes[idx].start + pipBoot.time : 0);
        startSeriesMode({
          startGlobal,
          quality: pipBoot.quality || undefined,
          autoPlay: pipBoot.playing !== false,
        });
      }
      return;
    }
    if (playMode === 'series') {
      if (!seriesActiveRef.current) {
        startSeriesMode();
      } else if (seriesEngineSeriesRef.current !== curSeries) {
        stopSeriesMode();
        startSeriesMode();
      }
    } else if (seriesActiveRef.current) {
      stopSeriesMode({ resumeEpisode: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playMode, data?.seriesId, data?.videoId, pipMode, pipBoot, seriesReloadNonce]);

  // 离开页面卸载时销毁全剧引擎并释放外部托管的 video。
  useEffect(() => () => {
    const engine = seriesEngineRef.current;
    seriesEngineRef.current = null;
    seriesEngineSeriesRef.current = '';
    seriesEngineQualityRef.current = '';
    pipSeriesQualityRef.current = null;
    seriesActiveRef.current = false;
    seriesStateRef.current = null;
    seriesStateSnapshotRef.current = null;
    if (engine) {
      try { engine.dispose(); } catch { /* ignore */ }
    }
    mediaController.releaseExternalVideo();
  }, [mediaController]);

  dataRef.current = data;
  seriesIdRef.current = seriesId;
  playEpisodeRef.current = playEpisode;

  // 应用内自建画中画：打开独立 WebView2 窗口，主页面暂停并镜像它的集数；关闭时回到画中画进度。
  const toggleNativePip = useCallback(() => {
    if (pipMode) return;
    const bridge = window as unknown as {
      goPipOpen?: (url: string, width: number, height: number) => unknown;
      goPipClose?: () => unknown;
      goPipIsOpen?: () => unknown;
    };
    if (!nativePipBridge) return;
    if (nativePipActiveRef.current) {
      pipCloseByMainPlayRef.current = false;
      if (typeof bridge.goPipIsOpen === 'function') {
        Promise.resolve(bridge.goPipIsOpen()).then((open) => {
          if (open) bridge.goPipClose?.();
          else pipEventRef.current(JSON.stringify({ type: 'closed', state: pipStateRef.current }));
        }).catch(() => {
          bridge.goPipClose?.();
        });
      } else {
        bridge.goPipClose?.();
      }
      return;
    }
    if (!data) return;
    const videoEl = videoRef.current?.getVideoElement?.() ?? null;
    const currentTime = videoEl && Number.isFinite(videoEl.currentTime)
      ? videoEl.currentTime
      : (videoRef.current?.currentTime || 0);
    const series = seriesActiveRef.current ? seriesStateRef.current : null;
    const videoPlaying = !!videoEl && !videoEl.paused && !videoEl.ended;
    const openPlaying = seriesActiveRef.current ? (series?.playing ?? videoPlaying) : videoPlaying;
    const url = new URL(window.location.href);
    url.searchParams.set('pip', '1');
    let openVideoId = data.videoId;
    let openTime = Math.max(0, currentTime);
    let openGlobal: number | undefined;
    if (seriesActiveRef.current) {
      // 桌面独立画中画窗口延续全剧模式：带上全剧全局进度与当前集/集内进度，窗内重建全剧引擎。
      const engine = seriesEngineRef.current;
      const liveGlobal = engine && Number.isFinite(engine.currentTime)
        ? engine.currentTime
        : (series?.globalTime ?? currentTime);
      openGlobal = Math.max(0, liveGlobal || 0);
      openVideoId = series?.episodeVideoId || data.videoId;
      openTime = Math.max(0, series?.localTime ?? currentTime);
      url.searchParams.set('pipSeriesMode', '1');
      url.searchParams.set('pipGlobalTime', String(openGlobal));
      url.searchParams.set('pipVideoId', openVideoId);
      url.searchParams.set('pipTime', String(openTime));
    } else {
      url.searchParams.delete('pipSeriesMode');
      url.searchParams.delete('pipGlobalTime');
      url.searchParams.set('pipVideoId', openVideoId);
      url.searchParams.set('pipTime', String(openTime));
    }
    url.searchParams.set('pipPlaying', openPlaying ? '1' : '0');
    url.searchParams.set('pipQuality', playbackQuality || effectiveQuality || '');
    const currentPrefs = readDramaPlayerPrefs();
    url.searchParams.set('pipRate', String(currentPrefs.rate));
    url.searchParams.set('pipDanmaku', currentPrefs.danmakuOn ? '1' : '0');
    const volumeState = usePlayerVolume.getState();
    url.searchParams.set('pipVolume', String(volumeState.volume));
    url.searchParams.set('pipMuted', volumeState.muted ? '1' : '0');
    url.searchParams.set('pipLastAudible', String(volumeState.lastAudible || volumeState.volume));
    const ratio = data.width > 0 && data.height > 0
      ? data.width / data.height
      : (portrait ? 9 / 16 : 16 / 9);
    let width = 480;
    let height = Math.round(width / ratio);
    if (ratio < 1) {
      height = 520;
      width = Math.round(height * ratio);
    }
    width = Math.max(200, Math.min(720, width));
    height = Math.max(140, Math.min(760, height));
    videoRef.current?.pause();
    // 初始快照兜底：若 PiP 首条 state 上报尚未到达就关窗，closed 仍能按这里的集数/进度/播放态接回。
    pipStateRef.current = {
      videoId: openVideoId,
      seriesId: data.seriesId || seriesId,
      index: seriesActiveRef.current ? (series?.episodeNumber || data.index || 0) : (data.index || 0),
      time: openTime,
      globalTime: openGlobal,
      seriesMode: seriesActiveRef.current,
      playing: openPlaying,
      rate: currentPrefs.rate,
      danmakuOn: currentPrefs.danmakuOn,
      quality: playbackQuality || effectiveQuality || '',
      effectiveQuality: effectiveQuality || '',
    };
    pipPendingTargetRef.current = null;
    pipPendingSeriesRef.current = null;
    pipSeriesQualityRef.current = null;
    setNativePipActive(true);
    nativePipActiveRef.current = true;
    try {
      const pixelRatio = Math.max(1, window.devicePixelRatio || 1);
      bridge.goPipOpen?.(
        url.toString(),
        Math.round(width * pixelRatio),
        Math.round(height * pixelRatio),
      );
    } catch {
      setNativePipActive(false);
      nativePipActiveRef.current = false;
    }
  }, [data, effectiveQuality, nativePipBridge, pipMode, playbackQuality, portrait, seriesId]);

  // 画中画窗口上报状态：主窗体据此镜像集数、在关闭时恢复进度。
  pipReportRef.current = () => {
    if (!pipMode) return;
    const bridge = window as unknown as { goPipReport?: (payload: string) => unknown };
    if (typeof bridge.goPipReport !== 'function') return;
    const video = videoRef.current?.getVideoElement?.() ?? null;
    const prefs = readDramaPlayerPrefs();
    const series = seriesActiveRef.current ? seriesStateRef.current : null;
    const bootSeries = !series && pipBoot?.seriesMode ? pipBoot : null;
    const localTime = series
      ? series.localTime
      : (bootSeries ? bootSeries.time : (video && Number.isFinite(video.currentTime) ? video.currentTime : (videoRef.current?.currentTime || 0)));
    const payload = {
      type: 'state',
      videoId: series?.episodeVideoId || bootSeries?.videoId || data?.videoId || '',
      seriesId: data?.seriesId || seriesId,
      index: series?.episodeNumber || data?.index || 0,
      time: localTime,
      globalTime: series ? series.globalTime : (bootSeries?.globalTime ?? undefined),
      seriesMode: !!(series || bootSeries),
      playing: series
        ? series.playing
        : (bootSeries && typeof pipBoot?.playing === 'boolean'
          ? pipBoot.playing
          : (!!video && !video.paused && !video.ended)),
      rate: prefs.rate,
      danmakuOn: prefs.danmakuOn,
      quality,
      effectiveQuality,
    };
    try {
      void bridge.goPipReport(JSON.stringify(payload));
    } catch {
      /* ignore */
    }
  };

  const applyMainPrefsFromPip = (rateValue?: number, danmakuValue?: boolean, qualityValue?: string, effectiveValue?: string) => {
    const hasRate = typeof rateValue === 'number' && Number.isFinite(rateValue);
    const hasDanmaku = typeof danmakuValue === 'boolean';
    const hasQuality = typeof qualityValue === 'string';
    if (!hasRate && !hasDanmaku && !hasQuality) return;
    const nextRate = hasRate ? Math.min(3, Math.max(0.5, rateValue as number)) : undefined;
    const prefs = readDramaPlayerPrefs();
    const patch: { rate?: number; danmakuOn?: boolean } = {};
    if (nextRate !== undefined && Math.abs(prefs.rate - nextRate) > 0.001) patch.rate = nextRate;
    if (hasDanmaku && prefs.danmakuOn !== danmakuValue) patch.danmakuOn = danmakuValue;
    if (Object.keys(patch).length) {
      patchDramaPlayerPrefs(patch);
      window.dispatchEvent(new CustomEvent('fanqie:player-prefs', {
        detail: { ...patch, rate: patch.rate ?? rateValue, danmakuOn: patch.danmakuOn ?? danmakuValue },
      }));
    }
    if (hasQuality) {
      // 画中画窗口上报的 quality 来自跨窗口桥，只接受空（自动）或当前可选清晰度标签。
      const nextQuality = matchPipQuality(qualityValue, resolutions.map((item) => item.label));
      if (nextQuality != null) {
        if (nativePipActiveRef.current && seriesActiveRef.current) {
          // 全剧 PiP 播放中：只记下目标画质，不拿隐藏主引擎的过时进度重启拉流；关窗时按 PiP 进度重建/接回。
          pipSeriesQualityRef.current = nextQuality;
        } else if (nextQuality !== quality) {
          // 独立窗口改了画质：主播放器同集换源并保持进度（pendingSeek 在 stream 切换里接住）。
          pendingSeekRef.current = videoRef.current?.currentTime || 0;
          changeQuality(nextQuality);
        }
      }
      void effectiveValue;
    }
  };

  pipEventRef.current = (payload: string) => {
    if (pipMode) return;
    let raw: Record<string, unknown>;
    try {
      raw = JSON.parse(payload) as Record<string, unknown>;
    } catch {
      return;
    }
    if (!raw || typeof raw !== 'object') return;
    // __fanqiePipEvent 是全局桥：没有激活的原生独立画中画窗口时忽略所有上报/关闭回执，
    // 避免旧或伪造事件重置播放器状态、清 pending 或改写偏好。
    if (!nativePipActiveRef.current) return;
    if (raw.type === 'closed') {
      const rawState = raw.state && typeof raw.state === 'object'
        ? raw.state as { videoId?: string; seriesId?: string; index?: number; time?: number; globalTime?: number; seriesMode?: boolean; playing?: boolean; rate?: number; danmakuOn?: boolean; quality?: string; effectiveQuality?: string }
        : null;
      // 首条 state 上报尚未到达就关窗时，用打开 PiP 时写入的初始快照兜底，避免丢失集数/进度/播放态。
      const state = rawState && rawState.videoId ? rawState : (pipStateRef.current ?? rawState);
      const closedTime = parsePipTime(state?.time);
      const wasMainPlay = pipCloseByMainPlayRef.current;
      pipCloseByMainPlayRef.current = false;
      pipPendingTargetRef.current = null;
      pipPendingSeriesRef.current = null;
      setNativePipActive(false);
      nativePipActiveRef.current = false;
      if (state) pipStateRef.current = state;
      const closedSeriesMode = !!state && (state.seriesMode === true || (seriesActiveRef.current && typeof state.globalTime === 'number'));
      // 全剧模式切清晰度由下面的 startSeriesMode 统一按画中画目标进度重建引擎，避免先按主窗旧进度 changeQuality 再跳。
      if (state) applyMainPrefsFromPip(state.rate, state.danmakuOn, closedSeriesMode ? undefined : state.quality, state.effectiveQuality);
      if (!state?.videoId) return;
      const targetTime = closedTime ?? 0;
      const targetSeries = String(state.seriesId || seriesId);
      if (targetSeries && targetSeries !== seriesId) {
        pipNavTargetRef.current = { seriesId: targetSeries, videoId: String(state.videoId), time: targetTime };
        pipSyncFromPipRef.current = true;
        nav(`/drama/${encodeURIComponent(targetSeries)}`);
        return;
      }
      if (closedSeriesMode && (seriesActiveRef.current || playMode === 'series')) {
        const targetVideoId = String(state.videoId);
        // 优先用主窗/PiP 上报记录的最新目标画质；首条上报未刷新时仍以已记录的为准。
        const targetQuality = pipSeriesQualityRef.current
          ?? matchPipQuality(state.quality, resolutions.map((item) => item.label));
        pipSeriesQualityRef.current = null;
        const actualQuality = seriesEngineQualityRef.current || quality;
        const qualityChanged = targetQuality != null && targetQuality !== actualQuality;
        const startAtPip = (nextQuality?: string) => {
          if (nextQuality != null) {
            setQuality(nextQuality);
            writeQuality(nextQuality);
          }
          const latest = dataRef.current;
          if (latest && targetVideoId && latest.videoId !== targetVideoId) {
            const next = applyOptimisticEpisodeData(latest, targetVideoId, nextQuality ?? playbackQuality, online);
            dataRef.current = next;
            setData(next);
          }
          const timeline = buildSeriesTimeline(toSeriesEpisodes(dataRef.current));
          const idx = timeline.episodes.findIndex((ep) => ep.videoId === targetVideoId);
          const fallbackGlobal = typeof state.globalTime === 'number' && Number.isFinite(state.globalTime)
            ? Math.max(0, state.globalTime)
            : 0;
          const startGlobal = closedTime != null
            ? (idx >= 0 ? timeline.episodes[idx].start + closedTime : fallbackGlobal)
            : fallbackGlobal;
          startSeriesMode({ startGlobal, quality: nextQuality, autoPlay: !!state.playing });
        };
        const engine = seriesEngineRef.current;
        if (qualityChanged) {
          startAtPip(targetQuality);
          return;
        }
        if (seriesActiveRef.current && engine) {
          const afterSeek = () => {
            if (seriesEngineRef.current !== engine) return;
            if (state.playing) engine.play();
            else engine.pause();
          };
          const fallbackGlobal = typeof state.globalTime === 'number' && Number.isFinite(state.globalTime)
            ? Math.max(0, state.globalTime)
            : null;
          if (targetVideoId) {
            void engine.seekEpisode(targetVideoId, targetTime).then(afterSeek).catch(() => undefined);
          } else if (fallbackGlobal != null) {
            void engine.seekGlobal(fallbackGlobal).then(afterSeek).catch(() => undefined);
          } else {
            afterSeek();
          }
          return;
        }
        startAtPip();
        return;
      }
      if (data && state.videoId !== data.videoId) {
        if (wasMainPlay) return;
        if (closedTime != null) pendingSeekRef.current = closedTime;
        pipSyncFromPipRef.current = true;
        playEpisode(String(state.videoId));
        return;
      }
      const el = videoRef.current;
      if (!el) return;
      if (closedTime != null && closedTime > 0) el.currentTime = closedTime;
      // 关闭时以独立窗口最后状态为准：它在播就续播，它已暂停就不播（wasMainPlay 为主窗点播后关窗的既有语义，单独处理）。
      if (wasMainPlay) void el.play().catch(() => undefined);
      else if (state.playing) void el.play().catch(() => undefined);
      return;
    }
    const state = raw as { videoId?: string; seriesId?: string; index?: number; time?: number; globalTime?: number; seriesMode?: boolean; playing?: boolean; rate?: number; danmakuOn?: boolean; quality?: string; effectiveQuality?: string };
    const stateTime = parsePipTime(state.time);
    pipStateRef.current = state;
    // 全剧原生 PiP 激活时画质变更只在关窗时按目标进度统一重建，避免主窗在 PiP 播放中重复起全剧引擎。
    const deferQualityForSeriesPip = nativePipActiveRef.current && seriesActiveRef.current;
    if (deferQualityForSeriesPip) {
      // 全剧 PiP 播放中：记录 PiP 上报的真实目标画质（与隐藏主引擎实际画质不同时才更新），
      // 等关窗时按 PiP 当前进度一次性重建；主窗主动改画质写入的 pipSeriesQualityRef 不被旧上报覆盖。
      const reportedQuality = matchPipQuality(state.quality, resolutions.map((item) => item.label));
      const actualQuality = seriesEngineQualityRef.current || quality;
      if (reportedQuality != null && reportedQuality !== actualQuality) {
        pipSeriesQualityRef.current = reportedQuality;
      }
    }
    applyMainPrefsFromPip(
      state.rate,
      state.danmakuOn,
      deferQualityForSeriesPip ? undefined : state.quality,
      state.effectiveQuality,
    );
    if (!nativePipActiveRef.current || !state.videoId) return;
    const pending = pipPendingTargetRef.current;
    if (pending && Date.now() - pending.at < 15000) {
      if (pending.source === 'main') {
        if (state.videoId !== pending.videoId) return;
        pipPendingTargetRef.current = null;
      } else {
        if (state.videoId === pending.videoId) return;
        pipPendingTargetRef.current = null;
      }
    } else {
      pipPendingTargetRef.current = null;
    }
    const pendingSeries = pipPendingSeriesRef.current;
    if (pendingSeries && Date.now() - pendingSeries.at < 15000) {
      if (String(state.seriesId || '') !== pendingSeries.seriesId) return;
      pipPendingSeriesRef.current = null;
    } else {
      pipPendingSeriesRef.current = null;
    }
    const targetSeries = String(state.seriesId || seriesId);
    if (targetSeries && targetSeries !== seriesId) {
      pipNavTargetRef.current = { seriesId: targetSeries, videoId: String(state.videoId), time: stateTime ?? 0 };
      pipSyncFromPipRef.current = true;
      nav(`/drama/${encodeURIComponent(targetSeries)}`);
      return;
    }
    // 原生 PiP 激活期间独立窗口是唯一播放权威：主窗体不调用 playEpisode/seekEpisode、
    // 不写 pendingSeekRef，只镜像当前集状态（全剧模式更新 data 的当前集；关窗时由 closed 分支接回准确进度）。
    if (seriesActiveRef.current && data) {
      const latest = dataRef.current;
      if (latest && state.videoId && state.videoId !== latest.videoId) {
        const next = applyOptimisticEpisodeData(latest, state.videoId, playbackQuality, online);
        dataRef.current = next;
        setData(next);
      }
      // 同时镜像全剧引擎状态供主窗控件/集数/弹幕使用；隐藏主引擎保持不动，关窗由 closed 分支接回。
      const currentData = dataRef.current;
      if (currentData && state.videoId) {
        const timeline = buildSeriesTimeline(toSeriesEpisodes(currentData));
        const epIndex = timeline.episodes.findIndex((ep) => ep.videoId === state.videoId);
        if (epIndex >= 0) {
          const ep = timeline.episodes[epIndex];
          const local = Math.max(0, stateTime ?? ep.duration);
          const global = typeof state.globalTime === 'number' && Number.isFinite(state.globalTime)
            ? Math.max(0, state.globalTime)
            : ep.start + local;
          const mirrored: SeriesEngineState = {
            globalTime: global,
            duration: timeline.totalDuration,
            episodeIndex: epIndex,
            episodeNumber: ep.index || (epIndex + 1),
            episodeVideoId: ep.videoId,
            episodeTitle: ep.title || '',
            episodeStart: ep.start,
            episodeDuration: ep.duration,
            localTime: local,
            playing: !!state.playing,
            bufferedEnd: global,
            buffering: false,
            unlockIndex: null,
            ended: false,
          };
          seriesStateRef.current = mirrored;
          seriesStateSnapshotRef.current = mirrored;
          setSeriesState(mirrored);
          setSeriesUnlockIndex(null);
        }
      }
    }
  };

  const pipCommandRef = useRef<(payload: string) => void>(() => undefined);
  pipCommandRef.current = (payload: string) => {
    if (!pipMode) return;
    let msg: { type?: string; videoId?: string; seriesId?: string; time?: number; rate?: number; danmakuOn?: boolean; quality?: string; playing?: boolean };
    try {
      msg = JSON.parse(payload) as { type?: string; videoId?: string; seriesId?: string; time?: number; rate?: number; danmakuOn?: boolean; quality?: string; playing?: boolean };
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'prefs') {
      const patch: { rate?: number; danmakuOn?: boolean } = {};
      if (typeof msg.rate === 'number' && Number.isFinite(msg.rate)) {
        patch.rate = Math.min(3, Math.max(0.5, msg.rate));
      }
      if (typeof msg.danmakuOn === 'boolean') patch.danmakuOn = msg.danmakuOn;
      if (Object.keys(patch).length) {
        patchDramaPlayerPrefs(patch);
        window.dispatchEvent(new CustomEvent('fanqie:pip-prefs', { detail: patch }));
      }
      if (typeof msg.quality === 'string' && msg.quality !== quality) {
        // 主窗体改画质时独立窗口同集换源并 seek 回当前进度（pendingSeek 在 onLoadedMetadata 接住）
        const el = videoRef.current?.getVideoElement?.() ?? null;
        pendingSeekRef.current = el && Number.isFinite(el.currentTime) ? el.currentTime : (videoRef.current?.currentTime || 0);
        changeQuality(msg.quality);
      }
      if (typeof msg.playing === 'boolean') {
        const engine = seriesActiveRef.current ? seriesEngineRef.current : null;
        if (engine) {
          if (msg.playing) engine.play();
          else engine.pause();
        } else {
          const el = videoRef.current;
          if (el) {
            if (msg.playing && el.paused) void el.play().catch(() => undefined);
            if (!msg.playing && !el.paused) el.pause();
          }
        }
      }
      return;
    }
    if (msg.type === 'episode' && msg.videoId) {
      if (msg.seriesId && msg.seriesId !== seriesId) {
        pipNavTargetRef.current = { seriesId: msg.seriesId, videoId: msg.videoId, time: parsePipTime(msg.time) ?? 0 };
        nav(`/drama/${encodeURIComponent(msg.seriesId)}`);
      } else if (seriesActiveRef.current && seriesEngineRef.current) {
        // 全剧画中画窗口：按引擎时间轴切集，保持跨集连播。
        seekSeriesEpisode(msg.videoId, { localSec: parsePipTime(msg.time) ?? 0, lockMode: 'reject' });
      } else if (msg.videoId !== data?.videoId) {
        playEpisode(msg.videoId);
      }
    } else if (msg.type === 'navigate' && msg.seriesId && msg.seriesId !== seriesId) {
      pipNavTargetRef.current = { seriesId: msg.seriesId, videoId: String(msg.videoId || ''), time: parsePipTime(msg.time) ?? 0 };
      nav(`/drama/${encodeURIComponent(msg.seriesId)}`);
    }
  };

  useEffect(() => {
    const bridge = window as unknown as {
      __fanqiePipEvent?: (payload: string) => void;
      __fanqiePipCommand?: (payload: string) => void;
    };
    bridge.__fanqiePipEvent = (payload) => pipEventRef.current(payload);
    bridge.__fanqiePipCommand = (payload) => pipCommandRef.current(payload);
    return () => {
      delete bridge.__fanqiePipEvent;
      delete bridge.__fanqiePipCommand;
    };
  }, []);

  useEffect(() => {
    const pending = pipPendingTargetRef.current;
    if (pending?.source === 'pip' && data?.videoId === pending.videoId) pipPendingTargetRef.current = null;
  }, [data?.videoId]);

  const prevSeriesRef = useRef(seriesId);
  useEffect(() => {
    if (prevSeriesRef.current === seriesId) return;
    prevSeriesRef.current = seriesId;
    if (pipMode || !nativePipActiveRef.current) return;
    if (pipSyncFromPipRef.current) {
      pipSyncFromPipRef.current = false;
      return;
    }
    pipPendingSeriesRef.current = { seriesId, at: Date.now() };
    (window as unknown as { goPipCommand?: (payload: string) => void }).goPipCommand?.(
      JSON.stringify({ type: 'navigate', seriesId }),
    );
  }, [seriesId, pipMode]);

  // 独立窗口（?pip=1）卸载时没有主窗体再关，销毁本窗全剧引擎与 MSE/Worker 并结束播放（与主窗体卸载关原生窗口的清理区分）。
  useEffect(() => {
    if (!pipMode) return undefined;
    return () => {
      videoRef.current?.pause();
      prewarmSchedulerRef.current?.reset();
      const engine = seriesEngineRef.current;
      seriesEngineRef.current = null;
      seriesEngineSeriesRef.current = '';
      seriesEngineQualityRef.current = '';
      seriesActiveRef.current = false;
      seriesStateRef.current = null;
      seriesStateSnapshotRef.current = null;
      if (engine) {
        try { engine.dispose(); } catch { /* ignore */ }
      }
      mediaController.releaseExternalVideo();
    };
  }, [pipMode, mediaController]);

  // 新开窗的 appState 可能还没水合：先用主窗带来的音量参数对齐 store，再让各链路同步（不广播、不回声）。
  useEffect(() => {
    if (!pipMode || !pipBoot) return;
    if (pipBoot.volume == null && pipBoot.muted == null) return;
    const current = usePlayerVolume.getState();
    applyBootVolume({
      volume: pipBoot.volume ?? current.volume,
      muted: pipBoot.muted ?? current.muted,
      lastAudible: pipBoot.lastAudible ?? pipBoot.volume ?? current.lastAudible,
    });
  }, [pipMode, pipBoot]);

  // 画中画窗口意外关闭（崩溃、系统关窗）时主窗体的 active 状态自愈，并按最后进度恢复。
  useEffect(() => {
    if (pipMode || !nativePipActive) return undefined;
    const bridge = window as unknown as { goPipIsOpen?: () => unknown };
    if (typeof bridge.goPipIsOpen !== 'function') return undefined;
    let checking = false;
    const check = () => {
      if (checking) return;
      checking = true;
      Promise.resolve(bridge.goPipIsOpen?.()).then((open) => {
        checking = false;
        if (!open && nativePipActiveRef.current) {
          pipEventRef.current(JSON.stringify({ type: 'closed', state: pipStateRef.current }));
        }
      }).catch(() => {
        checking = false;
      });
    };
    const timer = window.setInterval(check, 1200);
    window.addEventListener('focus', check);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', check);
    };
  }, [nativePipActive, pipMode]);

  // 按真实 <video> 的 videoWidth/videoHeight 校准播放方向（自动档且本次会话未被手动覆盖）。
  const syncPortraitFromVideo = () => {
    if (manualPortraitOverrideRef.current) return;
    const media = videoRef.current?.getVideoElement?.() ?? null;
    if (!media) return;
    const width = media.videoWidth;
    const height = media.videoHeight;
    if (!(width > 0 && height > 0)) return;
    setPortrait(resolveDramaOrientationPortrait(orientationRef.current, width, height));
  };

  // 元数据就绪后才能 seek，太靠前或快到结尾就不折腾了
  const onLoadedMetadata = () => {
    const v = videoRef.current;
    const saved = savedRef.current;
    // 全剧外部 video 也走这里，方向校准必须放在 seriesActiveRef 早退之前。
    syncPortraitFromVideo();
    if (!v || !data) return;
    // 全剧模式的外部 video 由引擎负责 seek/恢复，这里不能按分集逻辑处理全局 currentTime。
    if (seriesActiveRef.current) return;
    if (pendingSeekRef.current != null) {
      v.currentTime = pendingSeekRef.current;
      pendingSeekRef.current = null;
      resumeSeekPendingRef.current = false;
    } else if (saved && saved.videoId === data.videoId) {
      const total = v.duration || 0;
      if (saved.time > 3 && total > 0 && saved.time < total - 3) v.currentTime = saved.time;
    }
    // 新打开或刚切集时，元数据就绪即记入历史与书架，不等第一次 timeupdate。
    persistWatch(v.currentTime, true);
  };

  // 切清晰度：同一集换一条带 q 的流，实际换源与进度恢复由 streamSrc effect 统一处理。换源前把当前进度记进 pendingSeek。
  const changeQuality = useCallback((next: string) => {
    const cur = videoRef.current;
    const curTime = cur?.getVideoElement?.()?.currentTime ?? cur?.currentTime ?? 0;
    if (cur && Number.isFinite(curTime) && pendingSeekRef.current == null) pendingSeekRef.current = curTime;
    qualityFallbackRef.current = '';
    setVideoError('');
    setStreamChoice({
      videoId: data?.videoId || '',
      quality: pickDramaPlaybackQuality(resolutions, next) || next,
    });
    setQuality(next);
    writeQuality(next);
    if (seriesActiveRef.current) {
      // 全剧独立画中画窗口激活时，由 PiP 窗口重建自己的引擎并沿用它的进度；
      // 主窗只记目标画质，不用隐藏主引擎的过时进度重启后台拉流。
      if (!pipMode && nativePipActiveRef.current) {
        pipSeriesQualityRef.current = next;
        (window as unknown as { goPipCommand?: (payload: string) => void }).goPipCommand?.(
          JSON.stringify({ type: 'prefs', quality: next }),
        );
        return;
      }
      const engine = seriesEngineRef.current;
      const liveGlobal = engine && Number.isFinite(engine.currentTime) ? engine.currentTime : null;
      const globalTime = liveGlobal ?? seriesStateRef.current?.globalTime ?? (Number.isFinite(curTime) ? curTime : 0);
      const wasPlaying = seriesStateRef.current
        ? seriesStateRef.current.playing
        : !!(videoRef.current && !videoRef.current.paused);
      // 重启引擎时显式带上播放态：暂停中切清晰度不应自行续播。
      startSeriesMode({ startGlobal: globalTime, quality: next, autoPlay: wasPlaying });
      if (!pipMode && nativePipBridge) {
        (window as unknown as { goPipCommand?: (payload: string) => void }).goPipCommand?.(
          JSON.stringify({ type: 'prefs', quality: next }),
        );
      }
      return;
    }
    // 同步给独立画中画窗口：它那边同集换源并 seek 回当前进度。
    if (!pipMode && nativePipBridge) {
      (window as unknown as { goPipCommand?: (payload: string) => void }).goPipCommand?.(
        JSON.stringify({ type: 'prefs', quality: next }),
      );
    }
  }, [data?.videoId, resolutions, pipMode, nativePipBridge, startSeriesMode]);

  // 进度每 3 秒落一次盘，别给 localStorage 添麻烦。
  // 同时按实际播放墙钟累计观看时长，发送评论时回传 watch_duration。
  const onTimeUpdate = () => {
    const v = videoRef.current;
    if (!v) return;
    const now = performance.now();
    if (v.paused || v.ended || v.currentTime <= 0) {
      watchTick.current = 0;
    } else if (watchTick.current > 0) {
      addDramaWatchSeconds(seriesId, viewerKey, (now - watchTick.current) / 1000);
      watchTick.current = now;
    } else {
      watchTick.current = now;
    }
    if (seriesActiveRef.current) {
      persistSeriesWatch();
    } else {
      persistWatch(v.currentTime);
    }
  };

  // 换集或首次进页后进入「准备中」，能播了再收起来
  const currentVideoId = data?.videoId;
  useEffect(() => {
    if (!currentVideoId) return;
    if (seriesActiveRef.current) return;
    setPreparing(true);
    setVideoError('');
  }, [currentVideoId]);

  // 准备进度：/drama-stream 首次会下载并解密片源，轮询后端真实百分比
  useEffect(() => {
    if (!currentVideoId || switching || !preparing || seriesActiveRef.current) {
      setPrepProgress(null);
      return;
    }
    let alive = true;
    const tick = async () => {
      try {
        const query = new URLSearchParams({ videoId: currentVideoId });
        if (playbackQuality) query.set('q', playbackQuality);
        const response = await fetch(
          withDramaAuthToken('/drama-progress?' + query.toString()),
          { cache: 'no-store' },
        );
        if (!response.ok) return;
        const payload = (await response.json()) as { stage?: string; percent?: number };
        if (!alive) return;
        const percent = Number(payload.percent);
        setPrepProgress({
          stage: String(payload.stage || ''),
          percent: Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0,
        });
      } catch {
        /* 进度拿不到不影响播放 */
      }
    };
    void tick();
    const timer = window.setInterval(() => { void tick(); }, 400);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [currentVideoId, playbackQuality, preparing, switching]);

  // 播放器始终复用同一个原生 video 元素，换集/换档只替换片源并显式重新起播。
  useEffect(() => {
    if (!data) loadedStreamRef.current = '';
  }, [data]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v || !currentVideoId || !videoSrc) return;
    if (seriesActiveRef.current) return;
    if (loadedStreamRef.current === videoSrc) return;
    const sameEpisode = !!loadedStreamRef.current &&
      dramaStreamVideoId(loadedStreamRef.current) === currentVideoId;
    if (sameEpisode && pendingSeekRef.current == null) {
      pendingSeekRef.current = v.currentTime;
    }
    loadedStreamRef.current = videoSrc;
    setPreparing(true);
    setVideoError('');
    mediaController.setSource(videoSrc);
    try {
      v.load();
      if (nativePipActiveRef.current) v.pause();
      else if (pipMode && pipBoot?.playing === false) v.pause();
      else if (useDramaPip.getState().mode === 'inpage') v.pause();
      else void v.play().catch(() => undefined);
    } catch {
      /* 自动播放被拦时用户点一下播放键即可 */
    }
  }, [currentVideoId, mediaController, pipBoot?.playing, pipMode, videoSrc, seriesReloadNonce]);

  // 浏览器原生视频 PiP 的进出状态：跟随 <video> 的 enter/leave 事件，按钮 active 与图标同步；
  // 用户在系统/浏览器小窗上点关闭时，主播放器仍在同一元素上，当前集/进度/播放态自然延续。
  useEffect(() => {
    if (pipMode) return undefined;
    const video = videoRef.current?.getVideoElement?.() ?? null;
    if (!video) return undefined;
    const onEnter = () => {
      videoPipActiveRef.current = true;
      setVideoPipActive(true);
    };
    const onLeave = () => {
      videoPipActiveRef.current = false;
      setVideoPipActive(false);
    };
    // 元素被替换（全剧接管 / 清晰度重启 / 退出全剧）后与真实 PiP 状态对齐，避免按钮残留 active。
    const syncActive = () => {
      let active = false;
      try {
        active = typeof document !== 'undefined' && document.pictureInPictureElement === video;
      } catch {
        active = false;
      }
      videoPipActiveRef.current = active;
      setVideoPipActive(active);
    };
    syncActive();
    video.addEventListener('enterpictureinpicture', onEnter);
    video.addEventListener('leavepictureinpicture', onLeave);
    return () => {
      video.removeEventListener('enterpictureinpicture', onEnter);
      video.removeEventListener('leavepictureinpicture', onLeave);
    };
  }, [pipMode, data?.videoId, videoSrc, seriesActive, seriesReloadNonce, quality]);

  // 画中画窗口使用独立播放器：显示原生控制条（自动隐藏），并定时把进度/集数上报给主窗体。
  useEffect(() => {
    if (!pipMode) return undefined;
    const video = videoRef.current?.getVideoElement?.() ?? null;
    if (!video) return undefined;
    // 全剧 PiP 由 DramaPipOverlay 自有 ±15s/进度条统一走 seekGlobal；不暴露裸原生进度条，
    // 避免直接改 video.currentTime 绕过全剧引擎导致游标不重定位/缓冲卡死。
    video.controls = !(seriesActive || pipBoot?.seriesMode);
    return () => {
      try {
        video.controls = false;
      } catch {
        /* ignore */
      }
    };
  }, [pipMode, data?.videoId, pipBoot?.seriesMode, seriesActive, quality, seriesReloadNonce]);

  useEffect(() => {
    if (!pipMode) return undefined;
    const bridge = window as unknown as { goPipReport?: unknown };
    if (typeof bridge.goPipReport !== 'function') return undefined;
    const report = () => pipReportRef.current();
    report();
    const timer = window.setInterval(report, 1000);
    window.addEventListener('pagehide', report);
    window.addEventListener('beforeunload', report);
    const video = videoRef.current?.getVideoElement?.() ?? null;
    const events = ['play', 'playing', 'pause', 'seeked', 'ended', 'loadedmetadata'];
    for (const event of events) video?.addEventListener(event, report);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('pagehide', report);
      window.removeEventListener('beforeunload', report);
      for (const event of events) video?.removeEventListener(event, report);
    };
  }, [pipMode, data?.videoId, seriesActive, quality, seriesReloadNonce]);

  // 离线回放只返回已缓存集，集号可能有空洞；上下集按列表相邻项而不是 index±1。
  const currentEpisodePos = data
    ? data.episodes.findIndex((episode) => episode.videoId === data.videoId)
    : -1;
  const nextEpisode = currentEpisodePos >= 0 ? data?.episodes[currentEpisodePos + 1] : undefined;
  const prevEpisode = currentEpisodePos > 0 ? data?.episodes[currentEpisodePos - 1] : undefined;
  const totalEpisodes = data ? (data.episodeCount || data.episodes.length) : 0;

  useEffect(() => {
    // 只清旧集的预热状态；下一集预热由 MediaController 在 load() 里按源地址接管或丢弃。
    // 注意不要在 setup 里 reset 调度器：接管预热时 onCanPlay 可能同步触发 schedulePrewarm，
    // 此时 setup 再 reset 会把刚排的新集预热取消掉。
    setPrewarmReadySource('');
    return () => {
      prewarmSchedulerRef.current?.reset();
    };
  }, [data?.videoId, seriesId]);

  const nextPrewarmEpisode = resolveDramaNextPrewarmEpisode(data);
  const nextPrewarmSource = online && nextPrewarmEpisode
    ? dramaStreamUrl(nextPrewarmEpisode.videoId, effectiveQuality, online)
    : '';

  const schedulePrewarm = useCallback(() => {
    if (!data || seriesActiveRef.current) return;
    const target = resolveDramaPrewarmTarget(
      data,
      seriesId,
      effectiveQuality,
      nextSeason?.seriesId || '',
    );
    if (!target) {
      mediaController.clearPrewarm();
      return;
    }
    prewarmSchedulerRef.current?.schedule(
      dramaPrewarmKey(target, nextPrewarmSource),
      DRAMA_PREWARM_DELAY_MS,
      // 后端 DramaPlay 预热的是该集之后的后续集：这里传当前集 N，才会预热到下一集 N+1。
      // 同时浏览器侧预建下一集的流解析与首段解码缓冲，切集时直接接管，避免重新起 worker。
      async () => {
        if (nextPrewarmSource) {
          mediaController.prewarm(nextPrewarmSource);
        } else {
          mediaController.clearPrewarm();
        }
        await api.dramaPlay(target.seriesId, target.videoId, target.quality);
      },
    );
  }, [data, effectiveQuality, mediaController, nextPrewarmSource, nextSeason?.seriesId, seriesId]);

  // 就绪后再兜底触发一次预热：即使 onCanPlay 早于切集重置 effect 到达，也能在 preparing 落下后补排。
  useEffect(() => {
    if (!data || seriesActiveRef.current || preparing || switching) return;
    schedulePrewarm();
  }, [data, preparing, switching, schedulePrewarm]);

  const switchEpisodeByStep = useCallback(
    (dir: number) => {
      if (!data || switching) return false;
      // 页内浮窗持有播放权时，主播放器的切集入口一律不动，避免主播放器换源起播造成双播。
      if (useDramaPip.getState().mode === 'inpage') return false;
      const at = data.episodes.findIndex((e) => e.videoId === data.videoId);
      if (at < 0) return false;
      const target = data.episodes[at + dir];
      if (!target) return dir > 0 ? goNextSeason() : false;
      if (seriesActiveRef.current && seriesEngineRef.current) {
        seekSeriesEpisode(target.videoId, { localSec: 0, lockMode: 'engine' });
        return true;
      }
      if (target.needUnlock) return false;
      playEpisode(target.videoId);
      return true;
    },
    [data, goNextSeason, playEpisode, seekSeriesEpisode, switching],
  );

  mediaActionsRef.current = {
    play: () => {
      // 页内浮窗持有播放权时不起播主播放器（避免与浮窗双播）
      if (useDramaPip.getState().mode === 'inpage') return;
      const video = videoRef.current;
      if (video?.paused) void video.play().catch(() => undefined);
    },
    pause: () => videoRef.current?.pause(),
    previous: () => {
      switchEpisodeByStep(-1);
    },
    next: () => {
      switchEpisodeByStep(1);
    },
  };

  const syncMediaPlaybackState = () => {
    try {
      const media = navigator.mediaSession;
      const video = videoRef.current;
      if (media) media.playbackState = video && !video.paused ? 'playing' : 'paused';
    } catch {}
  };

  useEffect(() => {
    const media = navigator.mediaSession;
    if (media) {
      const run = (name: 'play' | 'pause' | 'previous' | 'next') => () => {
        mediaActionsRef.current?.[name]();
      };
      try {
        media.setActionHandler('play', run('play'));
        media.setActionHandler('pause', run('pause'));
        media.setActionHandler('previoustrack', run('previous'));
        media.setActionHandler('nexttrack', run('next'));
      } catch {}
      syncMediaPlaybackState();
    }
    return bindAudiobookMediaSession;
  }, []);

  useEffect(() => {
    if (!data) return;
    try {
      const media = navigator.mediaSession;
      if (!media || typeof MediaMetadata === 'undefined') return;
      media.metadata = new MediaMetadata({
        title: data.title || '短剧',
        artist: `第${data.index}集`,
        album: '短剧',
        // 走网关 /cover-img 稳定地址：封面签名每集轮换，直接用原始 URL 等于每次都重新拉图
        artwork: data.cover ? [{ src: coverSrc(data.cover) }] : [],
      });
    } catch {}
  }, [data?.seriesId, data?.videoId, data?.title, data?.index, data?.cover]);

  // 播放器区域滚轮切集。控制条、Popover、滑块上的滚轮留给控件自己。
  // 短剧模式（最窄宽度）改用上下拖拽切集，窄屏不再依赖滚轮。
  useEffect(() => {
    const el = playerRef.current;
    if (!el || !data) return;
    const onWheel = (event: WheelEvent) => {
      if (narrowMode) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('.drama-controls, .ant-popover, .ant-slider, .drama-ep-rail, .drama-fs-drawer, .drama-fs-backdrop, button, input')) return;
      if (Math.abs(event.deltaY) < 8) return;
      event.preventDefault();
      const now = Date.now();
      if (now - gestureLock.current < GESTURE_LOCK_MS) return;
      gestureLock.current = now;
      switchEpisodeByStep(event.deltaY > 0 ? 1 : -1);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [data, switchEpisodeByStep, narrowMode]);

  // 短剧模式拖拽切集（Pointer，鼠标/触屏共用）：上拉下一集、下滑上一集。
  // 控件内起点不接管；已认定拖拽后 suppressClickRef 吞 click/dblclick；一次只切一集。
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    active: boolean;
  } | null>(null);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const [dragging, setDragging] = useState(false);
  // 已认定竖直拖拽后，吞掉紧随其后的 click/dblclick，避免误暂停或误进全屏
  const suppressClickRef = useRef(false);

  const cancelDrag = useCallback(() => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDragging(false);
    setDragOffsetY(0);
  }, []);

  // 拉宽或弹窗打开时取消进行中的拖拽，避免画面卡在偏移位。
  useEffect(() => {
    if (!narrowMode || episodesOpen || mobileMoreOpen || mobileInfoOpen || commentOpen || switchOpen || narrationOpen || downloadMode) cancelDrag();
  }, [narrowMode, episodesOpen, mobileMoreOpen, mobileInfoOpen, commentOpen, switchOpen, narrationOpen, downloadMode, cancelDrag]);

  const onPlayerPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    // 新一轮指针交互开始：上一下拖拽留下的「吞 click」标记到此作废，不会吃掉正常点击
    suppressClickRef.current = false;
    if (!narrowMode || pipMode || episodesOpen || mobileMoreOpen || mobileInfoOpen || commentOpen || switchOpen || narrationOpen || downloadMode) return;
    if (switching || preparing) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    // 控制条、进度条、选集面板、右侧切集条、弹幕输入、按钮、滑块：起点在控件内不接管。
    if (target?.closest('.drama-controls, .drama-controls-progress, .ant-popover, .ant-slider, .drama-ep-rail, .drama-fs-drawer, .drama-fs-backdrop, .drama-inplayer-eps, .drama-comment-row, .drama-mobile-dock, .drama-mobile-top, .drama-mobile-rail, button, input, textarea, select, a')) return;
    if (dragRef.current) return;
    wakeChrome();
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      active: false,
    };
    // 捕获后后续 move/up 都回到播放器，拖出画面再松手也不会丢事件
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* ignore */ }
  };

  const onPlayerPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.active) {
      if (!dramaDragIsVerticalIntent(dy, dx)) return;
      drag.active = true;
      setDragging(true);
    }
    const host = playerRef.current;
    const hostHeight = host?.clientHeight || 0;
    setDragOffsetY(dramaDragFollowOffset(dy, hostHeight));
    window.dispatchEvent(new Event('drama-controls-wake'));
  };

  const finishDrag = (event: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const wasActive = drag.active;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (wasActive) suppressClickRef.current = true;
    dragRef.current = null;
    setDragging(false);
    setDragOffsetY(0);
    try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
    if (cancelled || !wasActive) return;
    window.dispatchEvent(new Event('drama-controls-wake'));
    const direction = dramaDragDirection(dy, dx);
    if (!direction) return;
    const now = Date.now();
    if (now - gestureLock.current < GESTURE_LOCK_MS) return;
    gestureLock.current = now;
    switchEpisodeByStep(direction === 'next' ? 1 : -1);
  };

  const onPlayerPointerUp = (event: React.PointerEvent<HTMLDivElement>) => finishDrag(event, false);
  const onPlayerPointerCancel = (event: React.PointerEvent<HTMLDivElement>) => finishDrag(event, true);

  // 宽屏触摸上下滑（防抖 550ms）；窄屏由 Pointer 拖拽接管，此处跳过避免重复切集。
  const onPlayerTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
    if (narrowMode || dragRef.current) { touchStart.current = null; return; }
    const target = event.target as HTMLElement | null;
    if (target?.closest('.drama-controls, .ant-popover, .ant-slider, .drama-ep-rail, .drama-fs-drawer, .drama-fs-backdrop, button, input')) {
      touchStart.current = null;
      return;
    }
    const touch = event.touches[0];
    touchStart.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
  };

  const onPlayerTouchEnd = (event: React.TouchEvent<HTMLDivElement>) => {
    if (narrowMode || dragRef.current) { touchStart.current = null; return; }
    const start = touchStart.current;
    touchStart.current = null;
    if (!start) return;
    const touch = event.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dy) < SWIPE_MIN_PX || Math.abs(dy) <= Math.abs(dx) * 1.2) return;
    const now = Date.now();
    if (now - gestureLock.current < GESTURE_LOCK_MS) return;
    gestureLock.current = now;
    switchEpisodeByStep(dy > 0 ? -1 : 1);
  };

  // 单击暂停 / 双击全屏。
  //
  // 不用「延时判断单击还是双击」那一套：延时会让单击有 200ms 的迟滞手感，
  // 而且定时器和第二次点击的时序很难保证。改成 click 立刻生效、dblclick 再把
  // 那一下撤销掉——双击的第一下切了播放状态，dblclick 里切回去，净效果不变。
  // MouseEvent.detail 是点击次数，第二下（detail=2）直接忽略，不重复切。
  const pausedBeforeClick = useRef<boolean | null>(null);
  const onPlayerClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (narrowMode && dragRef.current?.active) return;
    if (suppressClickRef.current) { suppressClickRef.current = false; return; }
    if (event.detail > 1) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('.drama-controls, .ant-popover, .drama-player-mask, .drama-ep-rail, .drama-fs-drawer, .drama-fs-backdrop, button, input, .ant-slider')) {
      return;
    }
    // 选字/双击选词也会走到这里，用选区挡一下
    const selection = window.getSelection();
    if (selection && selection.toString().trim()) return;

    // 页内浮窗持有播放权时主播放器一律不动（单击画面/双击全屏都不碰它，避免双播）
    if (useDramaPip.getState().mode === 'inpage') return;
    const video = videoRef.current;
    if (!video) return;
    // 记下点前状态，供双击还原（原逻辑保留）
    pausedBeforeClick.current = video.paused;
    if (video.paused) void video.play().catch(() => undefined);
    else video.pause();
  };

  const onPlayerDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (narrowMode && dragRef.current?.active) return;
    if (suppressClickRef.current) { suppressClickRef.current = false; return; }
    // 页内浮窗持有播放权时不碰主播放器（单击已被挡，双击的还原逻辑一并跳过）
    if (useDramaPip.getState().mode === 'inpage') return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('.drama-controls, .ant-popover, .drama-player-mask, .drama-ep-rail, .drama-fs-drawer, .drama-fs-backdrop, button, input, .ant-slider')) {
      return;
    }
    event.preventDefault();
    // 还原单击切掉的播放状态
    const video = videoRef.current;
    const before = pausedBeforeClick.current;
    if (video && before !== null) {
      if (before && !video.paused) video.pause();
      else if (!before && video.paused) void video.play().catch(() => undefined);
    }
    togglePlayerFullscreen();
  };

  const toggleAutoNext = () => {
    setAutoNext((value) => {
      const next = !value;
      patchDramaPlayerPrefs({ autoNext: next });
      return next;
    });
  };

  const toggleFavorite = async () => {
    if (!data || !seriesKey || favoriteBusy) return;
    setFavoriteBusy(true);
    try {
      if (isFav) {
        await removeFromShelf(seriesKey);
        toastOk('已取消收藏，并从书架移除');
        return;
      }
      const book: Book = {
        id: seriesKey,
        title: data.title,
        author: '',
        cover: data.cover,
        description: data.intro,
        category: '短剧',
        wordCount: 0,
        status: data.status === '已完结' ? '已完结' : '连载中',
        latestChapter: '',
        drama: true,
        seriesId: seriesKey,
        vid: data.videoId,
        episodeCount: data.episodeCount,
        vertical: data.height > 0 && data.height >= data.width,
      };
      await addToShelf(book);
      void useBookshelf.getState().updateProgress(
        seriesKey,
        data.videoId,
        `第${data.index}集`,
        data.index - 1,
        data.episodeCount || data.episodes.length,
      ).catch(() => undefined);
      toastOk('已收藏');
    } catch (e) {
      toastError(e, '更新短剧收藏失败');
    } finally {
      setFavoriteBusy(false);
    }
  };

  const togglePortraitMode = () => {
    // 播放页内临时切换只影响当前观看布局，不写入/修改全局「播放方向」设置。
    manualPortraitOverrideRef.current = true;
    setPortrait((value) => !value);
  };

  const toggleDramaLike = async () => {
    if (!data?.videoId || likeBusy) return;
    if (!user) {
      useAccount.getState().openLogin();
      return;
    }
    const videoId = data.videoId;
    const next = !liked;
    const beforeCount = likeCount;
    const nextCount = Math.max(0, beforeCount + (next ? 1 : -1));
    setLiked(next);
    setLikeCount(nextCount);
    setLikeOverrides((prev) => ({ ...prev, [videoId]: { liked: next, count: nextCount } }));
    setLikeBusy(true);
    try {
      await api.dramaLike(videoId, next);
    } catch (e) {
      setLikeOverrides((prev) => ({ ...prev, [videoId]: { liked: !next, count: beforeCount } }));
      if (likeVideoRef.current === videoId) {
        setLiked(!next);
        setLikeCount(beforeCount);
      }
      toastError(e, next ? '点赞失败' : '取消点赞失败');
    } finally {
      if (likeVideoRef.current === videoId) setLikeBusy(false);
    }
  };

  // 只含当前浏览季的勾选集；切季后批量下载只带当前季（切季本身不切播放）
  const selectedDownloadEpisodes = [...downloadableSelectedEpisodes(browsingEpisodes, downloadSelected, browsingSeasonId)]
    .sort((a, b) => a.index - b.index);

  const enterDownloadMode = () => {
    if (!data) return;
    const alreadyOpen = downloadMode && episodesOpen;
    setDownloadMode(true);
    setEpisodesOpen(true);
    setRightCardOpen(false);
    setShortcutTipsOpen(false);
    if (!panelJobActive && !alreadyOpen) {
      const seasonId = browsingSeasonId || seriesKey;
      const sourceEpisodes = browsingEpisodes.length
        ? browsingEpisodes
        : (seasonId === currentSeriesId ? data.episodes : []);
      const fromIndex = seasonId === currentSeriesId ? data.index : 1;
      const picked = selectAllForSeason(
        sourceEpisodes.filter((episode) => episode.index >= fromIndex),
        seasonId,
        panelCachedIds,
      );
      setDownloadSelected((current) => {
        const next = clearSelectionForSeason(current, seasonId);
        picked.forEach((key) => next.add(key));
        return next;
      });
    }
  };

  const exitDownloadMode = () => {
    setDownloadMode(false);
    setDownloadSelected(new Set());
  };

  const toggleDownloadEpisode = (videoId: string) => {
    if (panelJobActive || panelCachedIds.has(videoId)) return;
    setDownloadSelected((current) => toggleDownloadSelection(current, browsingSeasonId, videoId));
  };

  // 切浏览季：只拉该季分集列表，不切播放；点具体集才切季（见面板 onClick）
  const browseEpisodeSeason = (targetSeriesId: string) => {
    const id = String(targetSeriesId || '').trim();
    if (!id || id === browsingSeasonId) return;
    setEpisodePanelSeasonId(id);
    setEpisodePanelSeasonError('');
    if (id === currentSeriesId) {
      if (data?.episodes?.length) {
        void refreshDownloaded(data.episodes.map((e) => e.videoId)).catch(() => undefined);
      }
      return;
    }
    const cached = episodePanelSeasonsData[id];
    if (cached) {
      if (cached.episodes.length) {
        const jobQuality = useDramaDownloads.getState().jobs[id]?.quality;
        void refreshDownloaded(cached.episodes.map((e) => e.videoId), jobQuality).catch(() => undefined);
      }
      return;
    }
    setEpisodePanelSeasonLoadingId(id);
    api
      .dramaPlay(id, '', readQuality())
      .then((res) => {
        const season: EpisodeSeason = {
          seriesId: res.seriesId || id,
          label: dramaSeasonLabel(res.title || ''),
          title: res.title || id,
          cover: res.cover || '',
          episodes: res.episodes || [],
          episodeCount: res.episodeCount || res.episodes?.length || 0,
        };
        setEpisodePanelSeasonsData((prev) => (prev[id] ? prev : { ...prev, [id]: season }));
        const jobQuality = useDramaDownloads.getState().jobs[id]?.quality;
        void refreshDownloaded(season.episodes.map((e) => e.videoId), jobQuality).catch(() => undefined);
      })
      .catch(() => {
        if (browsingSeasonIdRef.current === id) {
          setEpisodePanelSeasonError('这一季的分集暂时拉不出来，换回当前季或稍后再试');
        }
      })
      .finally(() => {
        setEpisodePanelSeasonLoadingId((prev) => (prev === id ? '' : prev));
      });
  };

  const stopDownloads = () => {
    if (browsingSeasonId) stopDownloadTask(browsingSeasonId);
  };

  const changeDownloadQuality = (next: string) => {
    setDownloadQuality(next);
    if (!data) return;
    const qualityNext = pickDramaQuality(resolutions, next)
      || next
      || data.defaultResolution
      || '';
    const ids = browsingEpisodes.map((episode) => episode.videoId);
    if (!ids.length) return;
    void refreshDownloaded(ids, qualityNext)
      .catch(() => undefined);
  };

  const startDownloads = async () => {
    if (!data || panelJobActive || selectedDownloadEpisodes.length === 0) return;
    const episodes = selectedDownloadEpisodes;
    // 任务绑浏览季的剧 id：下载页点开回到那一季，而不是当前播放季
    const targetSeriesId = browsingSeasonId || seriesKey;
    const targetTitle = browsingSeasonData?.title || data.title;
    const targetCover = browsingSeasonId === currentSeriesId ? data.cover : (browsingSeasonData?.cover || '');
    const targetEpisodeCount = browsingSeasonData?.episodeCount || episodes.length;
    const qualityForDownload = preferredDownloadQuality;
    await startDownloadTask({
      seriesId: targetSeriesId,
      title: targetTitle,
      cover: targetCover,
      episodeCount: targetEpisodeCount,
      quality: qualityForDownload,
      episodes: episodes.map((episode) => ({
        videoId: episode.videoId,
        index: episode.index,
        title: episode.title,
      })),
    });
    await refreshDownloaded(
      episodes.map((episode) => episode.videoId),
      qualityForDownload,
    ).catch(() => undefined);
  };

  const playBrowsedEpisode = (episodeVideoId: string) => {
    setEpisodesOpen(false);
    setShortcutTipsOpen(false);
    if (!episodeVideoId) return;
    if (browsingSeasonId === currentSeriesId) {
      if (seriesActiveRef.current && seriesEngineRef.current) {
        seekSeriesEpisode(episodeVideoId, { localSec: 0, lockMode: 'engine' });
        return;
      }
      if (episodeVideoId !== data?.videoId) playEpisode(episodeVideoId);
      return;
    }
    // 别季一集：切到该季后按所点 videoId 起播
    pendingNavEpisodeRef.current = episodeVideoId;
    nav(`/drama/${encodeURIComponent(browsingSeasonId)}`);
  };

  // 播完自动下一集（付费集不自动跳，让用户自己点）
  const onEnded = () => {
    watchTick.current = 0;
    syncMediaPlaybackState();
    // 全剧模式：整部剧结束由引擎 onEnded 处理，不触发分集自动下一集。
    if (seriesActiveRef.current) return;
    if (nextEpisode) {
      if (!nextEpisode.needUnlock && readDramaPlayerPrefs().autoNext) {
        playEpisode(nextEpisode.videoId);
        return;
      }
      const v = videoRef.current;
      if (v) persistWatch(v.currentTime, true);
      return;
    }
    if (readDramaPlayerPrefs().autoNext && goNextSeason()) return;
    const v = videoRef.current;
    if (v) persistWatch(v.currentTime, true);
  };

  const onMediaError = () => {
    if (!data) return;
    if (seriesActiveRef.current) return;
    if (!useBackup && data.backupUrl) {
      pendingSeekRef.current = mediaController.currentTime;
      setUseBackup(true);
      setPreparing(true);
      return;
    }
    const activeQuality = playbackQuality || effectiveQuality;
    if (
      activeQuality && fallbackPlaybackQuality &&
      activeQuality.toLowerCase() !== fallbackPlaybackQuality.toLowerCase() &&
      qualityFallbackRef.current !== data.videoId
    ) {
      qualityFallbackRef.current = data.videoId;
      pendingSeekRef.current = mediaController.currentTime;
      // 只在这集播放失败时降档，不覆盖用户的清晰度偏好。
      setStreamChoice({ videoId: data.videoId, quality: fallbackPlaybackQuality });
      setQuality(fallbackQuality);
      setPreparing(true);
      return;
    }
    setPreparing(false);
    setVideoError('这一集播放失败，请稍后重试或切换清晰度');
  };

  useEffect(() => {
    mediaController.setHandlers({
      onTranscodeProgress: (percent) => {
        setWasmProgress(percent != null ? Math.max(0, Math.min(100, Math.round(percent))) : null);
      },
      onLoadedMetadata: () => {
        onLoadedMetadata();
      },
      onVideoResize: () => {
        syncPortraitFromVideo();
      },
      onCanPlay: () => {
        setWasmProgress(null);
        setPreparing(false);
        if (seriesActiveRef.current) return;
        schedulePrewarm();
        if (!data || episodeIntroShownRef.current === data.videoId) return;
        episodeIntroShownRef.current = data.videoId;
        const rate = Math.min(3, Math.max(0.5, mediaController.playbackRate || 1));
        const durationMs = Math.round(2200 / rate);
        setEpisodeIntro({ key: Date.now(), index: data.index, durationMs });
        window.clearTimeout(episodeIntroTimerRef.current);
        episodeIntroTimerRef.current = window.setTimeout(() => setEpisodeIntro(null), durationMs + 80);
      },
      onPlay: () => {
        if (!pipMode && nativePipActiveRef.current) {
          pipCloseByMainPlayRef.current = true;
          (window as unknown as { goPipClose?: () => void }).goPipClose?.();
        }
        const audiobook = useAudio.getState();
        if (audiobook.open && audiobook.playing) audiobook.pause();
        watchTick.current = performance.now();
        syncMediaPlaybackState();
      },
      onTimeUpdate: () => {
        onTimeUpdate();
      },
      onPause: () => {
        watchTick.current = 0;
        syncMediaPlaybackState();
        if (seriesActiveRef.current) {
          persistSeriesWatch(true);
          return;
        }
        if (switching || preparing) return;
        const v = videoRef.current;
        if (v) persistWatch(v.currentTime, true);
      },
      onEnded: () => {
        onEnded();
      },
      onError: () => {
        onMediaError();
      },
      onPrewarmReady: (source) => {
        setPrewarmReadySource(source);
      },
      onPrewarmError: (source) => {
        setPrewarmReadySource((current) => (current === source ? '' : current));
      },
    });
  });

  const goBack = () => {
    if (Number(window.history.state?.idx || 0) > 0) nav(-1);
    else nav('/', { replace: true });
  };

  // 播放量与追剧数来自详情接口（series_play_cnt / followed_cnt），
  // 经典页头和移动端信息面板仍用这一行 sub。
  const sub = data
    ? [
      data.rightText || (data.episodeCount ? '共 ' + data.episodeCount + ' 集' : ''),
      data.status,
      '第 ' + data.index + ' 集',
      countText(data.playCount, '次播放'),
      countText(data.followCount, '人追剧'),
    ]
      .filter(Boolean)
      .join(' · ')
    : '';

  // 竖屏剧场左栏的剧目数据拆成两行，放进玻璃面板（功能按钮下方、简介上方）：
  // 第一行剧集规格，第二行当前集与播放/追剧热度。数字沿用 countText 的「48.6 万」写法。
  const metaFacts = data
    ? [
      totalEpisodes > 0 ? `全${totalEpisodes}集` : '',
      data.status,
      data.dramaType || '短剧',
    ].filter(Boolean)
    : [];
  const metaStats = data
    ? [
      `第 ${data.index} 集`,
      countText(data.playCount, '次播放'),
      countText(data.followCount, '人追剧'),
    ].filter(Boolean)
    : [];
  // 右侧探索卡：同原著的其他改编 + 热播短剧推荐（首次展开时才去拉，不占首屏）
  // 探索栏与改编抽屉共用同一套分组：系列剧按季成组，其余进入其他改编
  const rightSeriesGroups = visibleSeriesGroups(
    seriesLayout.series,
    albumLayout.series,
    currentSeriesId,
  );
  // 切换剧面板与探索栏共用同一口径：原著系列组与合集季组按专辑/组键合并补全。
  const switchSeriesGroups = visibleSeriesGroups(
    seriesLayout.series,
    albumLayout.series,
    currentSeriesId,
  );
  const preferredSeriesVisible = visibleSeriesGroups(switchLayout.series, [], currentSeriesId).length > 0;
  // 切换剧入口/计数要包含合集季回退组：无原著短剧只有 switchOptions 的当前占位项（1 条），
  // 若只按 switchOptions 计数，多季合集剧的切剧按钮会被隐藏、抽屉也打不开。
  // 原著系列组可见或没有合集季回退时保持原有计数不变。
  const switchCount = !preferredSeriesVisible && albumLayout.series.length > 0
    ? new Set([
      ...switchOptions.map((item) => item.seriesId).filter(Boolean),
      ...switchSeriesGroups.flatMap((group) => group.items.map((item) => item.seriesId).filter(Boolean)),
    ]).size
    : switchOptions.length;
  const rightOtherAdaptations = switchLayout.other.filter(
    (item) => item.seriesId !== currentSeriesId && !isAudiobookAdaptation(item),
  );
  const rightAdaptationIds = new Set([
    ...rightSeriesGroups.flatMap((group) => group.items.map((item) => item.seriesId)),
    ...rightOtherAdaptations.map((item) => item.seriesId),
  ]);
  const rightCast = (data?.celebrities || []).filter((item) => item.name);
  const rightRecommendations = recItems
    .filter((item) => item.seriesId
      && item.seriesId !== currentSeriesId
      && !rightAdaptationIds.has(item.seriesId))
    .slice(0, 10);
  // 页面全宽（≥960）：左简介栏默认完整展开；右探索栏点开时把左栏挤走并压紧主区，关闭后左栏回来。
  // 播放器全屏（含短剧模式）时左右侧栏由控制条「简 / 探」钮控制，默认跟随竖屏/横屏。
  const exploreExpanded = isFullscreen ? fullRightVisible : (autoExplore ? !wideExploreClosed : rightCardOpen);
  const leftPanelExpanded = isFullscreen ? fullLeftVisible : (!autoExplore || wideExploreClosed);
  const videoAspect = data?.width && data?.height ? data.width / data.height : 9 / 16;
  const centeredLeftPan = theater && portrait && !isFullscreen && !exploreExpanded;
  const closeLeftView = useCallback(() => {
    setLeftViewOpen(false);
    setLeftViewShift(0);
  }, []);
  const openLeftView = useCallback(() => {
    const page = pageRef.current;
    const body = page?.querySelector<HTMLElement>('.drama-body');
    const left = page?.querySelector<HTMLElement>('.drama-left-group');
    const player = playerRef.current;
    if (!page || !body || !left || !player) return;
    if (!window.matchMedia('(min-width: 761px)').matches) return;
    const bodyRect = body.getBoundingClientRect();
    const leftRect = left.getBoundingClientRect();
    const playerRect = player.getBoundingClientRect();
    if (!bodyRect.width || !leftRect.width || !playerRect.width) return;
    const right = page.querySelector<HTMLElement>('.drama-right-card');
    const rightRect = right?.getBoundingClientRect();
    const rightPeek = rightRect && rightRect.width > 0
      ? Math.max(0, Math.min(bodyRect.width, bodyRect.right - rightRect.left))
      : 0;
    const playerLeft = playerRect.left - bodyRect.left;
    const needed = leftRect.width + 22 - playerLeft;
    if (needed <= 1) return;
    const playerRight = playerRect.right - bodyRect.left;
    const allowed = bodyRect.width - rightPeek - 12 - playerRight;
    const shift = Math.max(0, Math.min(needed, allowed));
    if (shift <= 1) return;
    setLeftViewShift(Math.round(shift * 10) / 10);
    setLeftViewOpen(true);
  }, []);
  useEffect(() => {
    setLeftViewOpen(false);
    setLeftViewShift(0);
  }, [seriesId, isFullscreen, portrait, exploreExpanded]);
  useEffect(() => {
    if (!leftViewOpen) return undefined;
    const onResize = () => {
      setLeftViewOpen(false);
      setLeftViewShift(0);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [leftViewOpen]);

  // ---- 本集原著 ----
  // 原著书 id 来自详情接口（related_novel_book_id），映射表按它查。
  const novelBookId = data?.relatedNovelBookId || data?.book?.id || '';
  const openAudiobook = async (item: DramaAdaptation) => {
    if (!novelBookId) return;
    // 留在短剧页起播有声版：先停掉底层短剧视频，避免两路声音一起响
    videoRef.current?.pause();
    const seq = ++narrationStartRef.current;
    const toneKey = `abook:${item.seriesId}`;
    const bookTitle = data?.book?.title || data?.title || item.title;
    setNarrationOpen(true);
    const currentAudio = useAudio.getState();
    if (currentAudio.open && currentAudio.bookId === novelBookId) {
      if (currentAudio.toneKey === toneKey) {
        setNarrationStarting(false);
        return;
      }
      currentAudio.close();
    }
    setNarrationStarting(true);
    try {
      await useReader.getState().loadChapters(novelBookId);
      if (seq !== narrationStartRef.current) return;
      const ready = useReader.getState();
      const first = ready.bookId === novelBookId ? ready.chapters[0] : undefined;
      if (!first) {
        setNarrationStarting(false);
        toastError(ready.loadError || '章节列表还未准备好');
        return;
      }
      await useAudio.getState().start({
        bookId: novelBookId,
        bookTitle,
        chapterId: first.id,
        para: 0,
        toneKey,
      });
    } catch (e) {
      if (seq === narrationStartRef.current) toastError(e, '真人主播启动失败');
    } finally {
      if (seq === narrationStartRef.current) setNarrationStarting(false);
    }
  };
  const openAdaptation = (item: DramaAdaptation) => {
    // 真人讲书是原著的有声版本（abookId），不能用短剧详情/播放接口取剧
    if (isAudiobookAdaptation(item)) {
      void openAudiobook(item);
      return;
    }
    if (item.seriesId !== currentSeriesId) nav(`/drama/${item.seriesId}`);
  };
  useEffect(() => {
    if (!novelBookId) {
      setNovelMap(null);
      setNovelChapters([]);
      return;
    }
    const cacheKey = `${novelBookId}:${seriesKey}`;
    const cached = novelMapCache.get(cacheKey);
    if (cached) setNovelMap(cached);
    else setNovelMap(null);
    setNovelChapters(novelChaptersCache.get(novelBookId) ?? []);
    let alive = true;
    api
      .dramaTimePoint(novelBookId, seriesKey)
      .then((raw) => {
        if (!alive) return;
        const parsed = parseDramaTimePoint(raw);
        const usable = parsed.matchVideoId
          || parsed.seriesIds.length > 0
          || Object.keys(parsed.videoCover).length > 0
          || Object.keys(parsed.videoToNovel).length > 0
          || Object.keys(parsed.novelToVideo).length > 0;
        if (usable) {
          novelMapCache.set(cacheKey, parsed);
          setNovelMap(parsed);
        } else if (!cached) {
          setNovelMap(parsed);
        }
      })
      .catch(() => {
        // 保留已有缓存映射，别把返回后恢复的原著条冲掉
      });
    return () => {
      alive = false;
    };
  }, [novelBookId, seriesKey]);

  const switchBookRef = useRef('');
  useEffect(() => {
    if (!novelBookId) {
      switchBookRef.current = '';
      setSwitchItems([]);
      setOtherKind('');
      return;
    }
    if (switchBookRef.current !== novelBookId) {
      switchBookRef.current = novelBookId;
      setSwitchItems([]);
      setOtherKind('');
    }
    let alive = true;
    const apply = (items: DramaAdaptation[]) => {
      if (!alive) return;
      if (!items.length) return;
      setSwitchItems((prev) => {
        const merged = new Map(prev.map((item) => [item.seriesId, item]));
        for (const item of items) {
          if (item.playable || item.seriesId === seriesKey) merged.set(item.seriesId, item);
        }
        if (prev.length && merged.size < prev.length) return prev;
        return [...merged.values()].sort(
          (a, b) => Number(b.isMain) - Number(a.isMain) || a.order - b.order,
        );
      });
    };
    loadDramaAdaptations(novelBookId, seriesKey, apply)
      .then(apply)
      .catch(() => {
        // 同书切剧失败时保留上一份列表，别把已经显示的封面清空
      });
    return () => {
      alive = false;
    };
  }, [novelBookId, seriesKey]);

  useEffect(() => {
    if (!switchOpen) return;
    warmDramaCovers(switchOptions.map((item) => item.cover));
    // 只跟着列表数据源变化预热；switchOptions 每次 render 都是新数组
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [switchItems, novelMap, switchOpen]);
  // 当前这一集落在原著第几章第几段。
  // 服务端只标「一章开始的那一集」，同章后续集会查不到；这时往前找最近一个
  // 已标注且不晚于当前集的章节，避免第 3/5 集这种「本集原著」直接消失。
  const novelEntry = useMemo(() => {
    if (!data || !novelMap) return null;
    const direct = novelMap.videoToNovel[data.videoId]?.[0];
    if (direct) return direct;
    if (!data.episodes.length) return null;
    const episodeOrder = new Map(data.episodes.map((ep) => [ep.videoId, ep.index]));
    const chapterOrder = new Map(novelChapters.map((c, i) => [c.id, i]));
    const current = episodeOrder.get(data.videoId) || data.index;
    if (!current) return null;
    const points = new Map<string, DramaTimePointEntry>();
    for (const [videoId, entries] of Object.entries(novelMap.videoToNovel)) {
      const entry = entries?.[0];
      if (entry?.itemId) points.set(videoId, entry);
    }
    for (const [itemId, videos] of Object.entries(novelMap.novelToVideo)) {
      for (const videoId of videos) {
        if (!points.has(videoId)) {
          points.set(videoId, { itemId, startPara: 0, startTime: 0, endTime: 0 });
        }
      }
    }
    let bestEp = -1;
    let bestRank = -1;
    let bestEntry: DramaTimePointEntry | null = null;
    let nextEp = Infinity;
    for (const [videoId, entry] of points) {
      const ep = episodeOrder.get(videoId);
      if (!ep) continue;
      if (ep > current) {
        if (ep < nextEp) nextEp = ep;
        continue;
      }
      if (ep === current) return entry;
      const itemId = entry.itemId;
      const rank = chapterOrder.get(itemId) ?? -1;
      if (ep > bestEp || (ep === bestEp && rank > bestRank)) {
        bestEp = ep;
        bestRank = rank;
        bestEntry = entry;
      }
    }
    // 只有夹在两个已知章节起点之间才敢往前归；最后一条映射之后再往后
    // 全是未知区间，宁可退回「查看原著」也不把后面几十集都算成同一章。
    if (!Number.isFinite(nextEp)) return null;
    return bestEntry;
  }, [data, novelMap, novelChapters]);
  useEffect(() => {
    if (!novelBookId || !novelMap) return;
    if (
      Object.keys(novelMap.novelToVideo).length === 0
      && Object.keys(novelMap.videoToNovel).length === 0
    ) return;
    let alive = true;
    api
      .chapters(novelBookId)
      .then((list) => {
        if (alive) {
          novelChaptersCache.set(novelBookId, list);
          setNovelChapters(list);
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [novelBookId, novelMap]);
  // 章号只用章节列表里查得到的序号，查不到就退成不带章号的文案，绝不编数字
  const novelChapterNo = novelEntry
    ? novelChapters.findIndex((c) => c.id === novelEntry.itemId) + 1
    : 0;
  const novelTarget = novelEntry
    ? `/reader/${novelBookId}?chapter=${encodeURIComponent(novelEntry.itemId)}&para=${novelEntry.startPara}`
    : novelMap && (novelMap.matchVideoId || Object.keys(novelMap.videoCover).length > 0)
      // 匿名请求 has_ttv_info 恒为 false，只有 match_video_id / 封面表：跳到该书第 1 章
      ? `/reader/${novelBookId}`
      : '';
  // 只有拿到逐集映射（VideoToNovelMap）才敢写「本集」；匿名请求这个表恒为空，
  // 那时只能落到书的第一章，写「本集原著」就是骗人。
  const novelLabel = novelEntry
    ? (novelChapterNo > 0 ? `本集原著 · 第 ${novelChapterNo} 章` : '本集原著')
    : '查看原著';

  const downloadOverall = panelDownloadJobBySeason
    ? Math.min(100, Math.round(panelDownloadJobBySeason.overall || (
      ((panelDownloadJobBySeason.done + panelDownloadJobBySeason.failed + panelDownloadJobBySeason.skipped)
        + (isDramaJobActive(panelDownloadJobBySeason) && panelDownloadJobBySeason.percent > 0 && panelDownloadJobBySeason.percent < 100
          ? panelDownloadJobBySeason.percent / 100
          : 0))
      / Math.max(1, panelDownloadJobBySeason.total) * 100
    )))
    : 0;
  const downloadStageText = (() => {
    if (!panelDownloadJobBySeason) return '';
    if (panelDownloadJobBySeason.state === 'queued') return '排队中';
    if (panelDownloadJobBySeason.state === 'paused') return '已暂停';
    if (panelDownloadJobBySeason.state === 'canceled') return '已停止';
    if (panelDownloadJobBySeason.state === 'error') return '下载失败';
    if (panelDownloadJobBySeason.state === 'done') return panelDownloadJobBySeason.failed > 0 ? '部分完成' : '已完成';
    switch (panelDownloadJobBySeason.stage) {
      case 'h264': return '转码 H.264';
      case 'checking': return '检查缓存';
      case 'waiting_transcode': return '等待准备';
      case 'transcoding': return '准备中';
      case 'queued': return '排队中';
      default: return '下载中';
    }
  })();
  const downloadRateText = isDramaJobActive(panelDownloadJobBySeason) && panelDownloadJobBySeason
    ? taskSpeedText(panelDownloadJobBySeason.speedBps, panelDownloadJobBySeason.etaSec)
    : '';
  const panelQualityJob = panelDownloadJobBySeason ?? downloadJob;
  const downloadQualityOptions = (() => {
    const options: { value: string; label: string }[] = [];
    const seen = new Set<string>();
    const add = (value: string, label?: string) => {
      if (seen.has(value)) return;
      seen.add(value);
      options.push({ value, label: label ?? (value || '自动（最高）') });
    };
    add('', '自动（最高）');
    resolutions.forEach((item) => {
      add(item.label, item.label);
    });
    DRAMA_QUALITY_OPTIONS.forEach((item) => add(item.value, item.label));
    if (panelQualityJob?.quality) add(panelQualityJob.quality, panelQualityJob.quality);
    return options;
  })();
  const prepPercent = wasmProgress != null
    ? Math.round(wasmProgress)
    : prepProgress ? Math.round(prepProgress.percent) : null;
  const prepLabel = (() => {
    if (switching) return '换集中…';
    if (wasmProgress != null) {
      return `正在优化这一集${prepPercent != null ? ` ${prepPercent}%` : ''}（仅首次）`;
    }
    if (!prepProgress) return '正在准备这一集…';
    const pct = prepPercent != null && prepPercent > 0 ? ` ${prepPercent}%` : '';
    switch (prepProgress.stage) {
      case 'done':
        return '马上开始…';
      case 'transcoding':
        return `正在准备这一集${pct}`;
      case 'downloading':
        return `正在下载这一集${pct}`;
      case 'error':
        return '准备失败，稍后重试';
      default:
        return '正在准备这一集…';
    }
  })();
  const prepValue = !switching && wasmProgress != null
    ? wasmProgress / 100
    : !switching
      && prepProgress
      && prepProgress.stage !== 'idle'
      && prepProgress.stage !== 'queued'
      && prepProgress.stage !== 'error'
      && prepPercent != null
      && prepPercent > 0
      ? prepPercent / 100
      : undefined;

  // 选集抽屉：桌面竖屏剧场挂进播放器里（底部上滑、与 9:16 画布同宽）；
  // 播放器全屏等其它模式仍挂到页面层级铺满。
  const renderEpisodesDrawer = (drama: DramaPlay, extraClass = '') => (
    <aside
      className={`drama-fs-drawer${extraClass}`}
      role="dialog"
      aria-label={downloadMode ? '选集与下载' : '选集'}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <header className="drama-fs-drawer-head">
        <div className="drama-fs-drawer-title">
          <h3>{drama.title}</h3>
          <p>
            {[
              drama.dramaType || '短剧',
              drama.status,
              countText(drama.playCount, '次播放'),
            ].filter(Boolean).join(' · ')}
          </p>
        </div>
        <button
          type="button"
          className="drama-fs-close"
          title="关闭选集"
          aria-label="关闭选集"
          onClick={() => {
            setEpisodesOpen(false);
            setShortcutTipsOpen(false);
          }}
        >
          <CloseOutlined />
        </button>
      </header>
      <div className="drama-fs-drawer-sub">
        <div className="drama-fs-mode-tabs" role="tablist" aria-label="选集与下载">
          <button
            type="button"
            role="tab"
            aria-selected={!downloadMode}
            className={!downloadMode ? 'active' : ''}
            onClick={() => setDownloadMode(false)}
          >
            选集
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={downloadMode}
            className={downloadMode ? 'active' : ''}
            onClick={() => {
              if (!downloadMode) enterDownloadMode();
            }}
          >
            下载
          </button>
        </div>
        <span>
          {downloadMode
            ? `已选 ${selectedDownloadEpisodes.length} 集`
            : browsingSeasonId === currentSeriesId
              ? `看到 ${drama.index} / ${totalEpisodes}`
              : `第 ${seasonLabelFor(browsingSeason || { label: '' }, browsingSeasonIndex)} · 共 ${browsingSeasonData?.episodeCount || browsingEpisodes.length} 集`}
        </span>
      </div>
      {episodePanelSeasonList.length >= 2 && (
        <SeasonScrollStrip activeKey={browsingSeasonId}>
          {episodePanelSeasonList.map((season, seasonIndex) => {
            const isBrowsing = season.seriesId === browsingSeasonId;
            const isPlaying = season.seriesId === currentSeriesId;
            const label = seasonLabelFor(season, seasonIndex);
            return (
              <button
                key={season.seriesId}
                type="button"
                role="tab"
                aria-selected={isBrowsing}
                className={`drama-fs-season-chip${isBrowsing ? ' active' : ''}${isPlaying ? ' is-playing' : ''}`}
                title={`${season.title}${isPlaying ? '（正在播放）' : ''}`}
                onClick={() => browseEpisodeSeason(season.seriesId)}
              >
                {label}
                {isPlaying && <span className="drama-fs-season-dot" aria-hidden="true" />}
              </button>
            );
          })}
        </SeasonScrollStrip>
      )}
      {downloadMode && (
        <div className="drama-download-tools drama-sheet-download-tools">
          <div className="drama-download-status">
            {panelDownloadJobBySeason ? (
              <span>
                {downloadStageText}
                {' · '}
                <b>{panelDownloadJobBySeason.done + panelDownloadJobBySeason.skipped}/{panelDownloadJobBySeason.total}</b> 集
                {panelDownloadJobBySeason.skipped ? ` · 跳过 ${panelDownloadJobBySeason.skipped}` : ''}
              </span>
            ) : (
              <span>已选 <b>{selectedDownloadEpisodes.length}</b> 集</span>
            )}
            {downloadProgress && (
              <span>
                {panelDownloadJobBySeason?.failed ? `失败 ${panelDownloadJobBySeason.failed} 集` : `${downloadOverall}%`}
              </span>
            )}
          </div>
          {downloadProgress && (
            <div className="drama-download-meter" aria-label={`下载进度 ${downloadOverall}%`}>
              <i style={{ width: `${downloadOverall}%` }} />
            </div>
          )}
          {downloadRateText && (
            <div className="drama-download-rate">
              {downloadRateText}
              {panelDownloadJobBySeason?.quality ? ` · ${panelDownloadJobBySeason.quality}` : ''}
            </div>
          )}
          {panelDownloadJobBySeason && !isDramaJobActive(panelDownloadJobBySeason) && panelDownloadJobBySeason.state !== 'done' && panelDownloadJobBySeason.message && (
            <div className="drama-download-note">{panelDownloadJobBySeason.message}</div>
          )}
          <div className="drama-download-actions">
            {isDramaJobActive(panelDownloadJobBySeason) ? (
              <>
                <button type="button" className="danger" onClick={stopDownloads}>停止后续</button>
                <button type="button" onClick={() => nav('/downloads')}>下载页</button>
              </>
            ) : (
              <>
                {panelDownloadJobBySeason && (panelDownloadJobBySeason.state !== 'done' || panelDownloadJobBySeason.failed > 0 || panelDownloadJobBySeason.failedIds.length > 0) && (
                  <button
                    type="button"
                    className="primary"
                    onClick={() => resumeDownloadTask(browsingSeasonId)}
                  >
                    {panelDownloadJobBySeason.failed > 0 || panelDownloadJobBySeason.failedIds.length > 0
                      ? '重试失败'
                      : panelDownloadJobBySeason.state === 'paused'
                        ? '继续下载'
                        : '恢复下载'}
                  </button>
                )}
                {panelDownloadJobBySeason && (
                  <button type="button" onClick={() => nav('/downloads')}>下载页</button>
                )}
                {panelDownloadJobBySeason && (
                  <button type="button" onClick={() => removeDownloadTask(browsingSeasonId)}>移除任务</button>
                )}
                <button
                  type="button"
                  onClick={() => setDownloadSelected((current) => {
                    const picked = selectAllForSeason(browsingEpisodes, browsingSeasonId, panelCachedIds);
                    const next = clearSelectionForSeason(current, browsingSeasonId);
                    picked.forEach((key) => next.add(key));
                    return next;
                  })}
                >
                  全选
                </button>
                <button type="button" onClick={() => setDownloadSelected((current) => clearSelectionForSeason(current, browsingSeasonId))}>清空</button>
                <button
                  type="button"
                  className="primary"
                  disabled={selectedDownloadEpisodes.length === 0}
                  onClick={() => void startDownloads()}
                >
                  {panelDownloadJobBySeason ? '下载所选' : '开始下载'}
                </button>
              </>
            )}
          </div>
          {!isDramaJobActive(panelDownloadJobBySeason) && (
            <label className="drama-download-quality" title="离线保存所选清晰度的原始片源，不重新转码">
              <span>下载清晰度</span>
              <select
                aria-label="短剧下载清晰度"
                value={downloadQualityValue}
                onChange={(event) => changeDownloadQuality(event.target.value)}
              >
                {downloadQualityOptions.map((item) => (
                  <option key={item.value || 'auto'} value={item.value}>{item.label}</option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      <div className="drama-fs-grid" aria-label={downloadMode ? '选择要下载的剧集' : '剧集列表'}>
        {episodePanelSeasonLoadingId === browsingSeasonId && browsingSeasonId !== currentSeriesId ? (
          <div className="drama-fs-grid-note" role="status">正在拉这一季的分集…</div>
        ) : browsingEpisodes.length ? browsingEpisodes.map((ep) => {
          const isPlayingEp = browsingSeasonId === currentSeriesId && ep.videoId === drama.videoId;
          const epState = downloadEpisodeState(ep.videoId, {
            cached: panelCachedIds,
            failedIds: panelDownloadJobBySeason?.failedIds,
            downloadingIds: panelDownloadingIds,
          });
          const selected = downloadMode && downloadSelected.has(downloadSelectionKey(browsingSeasonId, ep.videoId));
          const cached = epState === 'cached';
          // 只标浏览器侧真正拿到首帧数据、且与当前下一集流地址完全一致的预热目标。
          const prewarmed = shouldShowDramaPrewarmBadge({
            episodeVideoId: ep.videoId,
            nextEpisode: nextPrewarmEpisode,
            nextSource: nextPrewarmSource,
            readySource: prewarmReadySource,
            browsingSeasonId,
            currentSeriesId,
            isPlayingEpisode: isPlayingEp,
          });
          return (
            <button
              key={`${browsingSeasonId}:${ep.videoId}`}
              ref={isPlayingEp ? fsActiveEpRef : undefined}
              type="button"
              className={
                'drama-fs-ep'
                + (isPlayingEp ? ' active' : '')
                + (!isPlayingEp && browsingSeasonId === currentSeriesId && ep.index < drama.index ? ' watched' : '')
                + (ep.needUnlock ? ' locked' : '')
                + (selected ? ' selected' : '')
                + (cached ? ' downloaded' : '')
                + (prewarmed ? ' prewarmed' : '')
                + (epState === 'failed' ? ' ep-failed' : '')
                + (epState === 'downloading' ? ' ep-downloading' : '')
              }
              disabled={ep.needUnlock && !seriesActive}
              title={
                ep.needUnlock
                  ? '这一集要解锁才能看'
                  : cached
                    ? `已下载到应用数据目录${prewarmed ? '，下一集已预载' : ''}`
                    : epState === 'failed'
                      ? '这一集下载失败，可重试'
                      : epState === 'downloading'
                        ? '正在下载这一集'
                        : downloadMode
                          ? (selected ? '取消选择这一集' : '选择这一集下载')
                          : prewarmed
                            ? `第 ${ep.index} 集，下一集已预载`
                            : `第 ${ep.index} 集`
              }
              aria-label={`第 ${ep.index} 集${isPlayingEp ? '，正在播放' : ''}${cached ? '，已下载' : epState === 'failed' ? '，下载失败' : epState === 'downloading' ? '，下载中' : ''}${prewarmed ? '，已预载' : ''}`}
              aria-current={isPlayingEp ? 'true' : undefined}
              aria-pressed={downloadMode ? selected : undefined}
              onClick={() => {
                if (downloadMode) {
                  toggleDownloadEpisode(ep.videoId);
                  return;
                }
                playBrowsedEpisode(ep.videoId);
              }}
            >
              <span className="drama-fs-ep-num">
                {isPlayingEp && (
                  <span className="drama-fs-ep-play" aria-hidden="true"><PlayTriangleIcon /></span>
                )}
                {ep.index}
              </span>
              {cached && <span className="drama-fs-ep-cache" aria-hidden="true" />}
              {epState === 'failed' && !cached && <span className="drama-fs-ep-failed-dot" aria-hidden="true" />}
              {epState === 'downloading' && !cached && <span className="drama-fs-ep-downloading-dot" aria-hidden="true" />}
              {prewarmed && <span className="drama-fs-ep-prewarm" aria-hidden="true">已预载</span>}
            </button>
          );
        }) : (
          <div className="drama-fs-grid-note" role="status">
            {episodePanelSeasonError || '这一季暂时没有分集信息'}
          </div>
        )}
      </div>
      <footer className="drama-fs-foot">
        <button
          type="button"
          className="drama-fs-autoplay"
          role="switch"
          aria-checked={autoNext}
          onClick={toggleAutoNext}
        >
          <span className={`drama-fs-switch${autoNext ? ' on' : ''}`} aria-hidden="true"><i /></span>
          <span>自动连播</span>
        </button>
        <button
          type="button"
          className="drama-fs-shortcut-btn"
          aria-expanded={shortcutTipsOpen}
          onClick={() => setShortcutTipsOpen((value) => !value)}
        >
          <span className="drama-fs-shortcut-mark" aria-hidden="true">?</span>
          <span>快捷键</span>
        </button>
      </footer>
      {shortcutTipsOpen && (
        <div className="drama-fs-shortcut-pop" role="status">
          <span><kbd>←</kbd><kbd>→</kbd> 快退 / 快进 5 秒</span>
          <span><kbd>↑</kbd><kbd>↓</kbd> 音量 ±5%</span>
          <span><kbd>Esc</kbd> 关闭选集 / 退出全屏</span>
          <span>双击画面 进入 / 退出全屏</span>
        </div>
      )}
    </aside>
  );

  if (pipMode) {
    return (
      <div className="drama-pip-page">
        <div ref={playerRef} className="drama-pip-stagehost">
          <div ref={stageRef} className="drama-media-stage" />
        </div>
        {data ? (
          <>
            <DramaPipOverlay
              videoRef={videoRef}
              data={data}
              busy={switching || preparing || (seriesActive && !seriesState)}
              initialRate={pipBoot?.rate ?? undefined}
              initialDanmakuOn={pipBoot?.danmakuOn ?? undefined}
              seriesMode={seriesActive}
              seriesVideoId={seriesState?.episodeVideoId || data.videoId}
              seriesEpisodeOffset={seriesState?.episodeStart || 0}
              seriesEpisodeDuration={seriesState?.episodeDuration || 0}
              seriesGlobalTime={seriesState?.globalTime || 0}
              seriesTotalDuration={seriesState?.duration || 0}
              onSeriesSeek={(sec) => {
                const engine = seriesEngineRef.current;
                if (!engine) return;
                void engine.seekGlobal(sec).catch((err) => setSeriesError(humanizeError(err as Error, '全剧跳转失败')));
              }}
              resolutions={resolutions}
              quality={quality}
              effectiveQuality={effectiveQuality || data.defaultResolution || ''}
              onQualityChange={changeQuality}
              onPlayingReport={() => { pipReportRef.current(); }}
              onPrefsChange={() => {
                pipReportRef.current();
              }}
            />
            {(videoError || error || seriesError) && (
              <div className="drama-pip-error" role="alert">{videoError || error || seriesError}</div>
            )}
          </>
        ) : (
          <div className="drama-pip-page-loading" role="status">
            <i />
            <span>{loading ? '正在加载…' : (error || '打不开这部剧')}</span>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      ref={pageRef}
      className={`drama-page theater-mode ${portrait ? 'portrait-mode' : 'landscape-mode'}`}
      style={{
        // 背景图用稳定 key 的网关缓存地址（带 ?src= 供首次回源），并转义后放进 CSS url()
        ...(data?.cover ? { '--theater-cover': cssUrlValue(coverBackgroundSrc(data.cover)) } : {}),
        '--drama-video-ratio': String(videoAspect),
      } as CSSProperties}
    >
      <div ref={parallaxRef} className="drama-parallax-bg" aria-hidden="true" />
      <div className="drama-pointer-glow" aria-hidden="true">
        <i ref={pointerGlowRef} />
      </div>
      {!theater && (
      <header key="head" className="drama-head">
        <div className="drama-head-left">
          <button type="button" className="detail-back drama-back" onClick={goBack} aria-label="返回">
            <ArrowLeftOutlined />
            <span>{portrait ? '短剧' : '返回'}</span>
          </button>
        </div>
        <div className="drama-head-text">
          <h1 className="drama-title">{data?.title || '短剧'}</h1>
          <p className="drama-sub">{sub || '\u00a0'}</p>
        </div>
        <div className="drama-head-right">
          <>
              <button
                type="button"
                className={`drama-head-action${switchOpen ? ' active' : ''}`}
                title="切换其他改编剧"
                aria-pressed={switchOpen}
                onClick={() => setSwitchOpen(true)}
              >
                <SwapOutlined />
                <span>{switchCount > 1 ? `切剧 ${switchCount}` : '切剧'}</span>
              </button>

              {novelTarget && (
                <button
                  type="button"
                  className="drama-head-action drama-novel-link"
                  title={`${novelLabel}：看对应的原著章节`}
                  onClick={() => nav(novelTarget)}
                >
                  <BookOutlined />
                  <span>{novelLabel}</span>
                </button>
              )}
              <button
                type="button"
                className={`drama-head-action${commentOpen ? ' active' : ''}`}
                title={
                  epCommentCount != null || seriesCommentCount != null
                    ? `评论：集评 ${epCommentCount ?? '…'} · 剧评 ${seriesCommentCount ?? '…'}`
                    : '评论：集评与剧评'
                }
                aria-pressed={commentOpen}
                onClick={() => setCommentOpen((v) => !v)}
              >
                <MessageOutlined />
                <span>{epCommentCount == null ? '评' : `评 ${commentCountText(epCommentCount)}`}</span>
              </button>
              <button
                type="button"
                className={`drama-head-action${isFav ? ' active' : ''}`}
                title={isFav ? '取消收藏' : '收藏这部剧'}
                aria-pressed={isFav}
                aria-busy={favoriteBusy}
                disabled={favoriteBusy}
                onClick={() => void toggleFavorite()}
              >
                {favoriteBusy ? <LoadingOutlined /> : isFav ? <StarFilled /> : <StarOutlined />}
                <span>{favoriteBusy ? '保存中' : isFav ? '已收藏' : '收藏'}</span>
              </button>
              <button
                type="button"
                className={`drama-head-action${downloadMode ? ' active' : ''}`}
                title={downloading ? '打开下载页' : downloadMode ? '退出下载选择' : '选择剧集下载'}
                onClick={() => {
                  if (downloading) {
                    nav('/downloads');
                    return;
                  }
                  if (downloadMode) exitDownloadMode();
                  else enterDownloadMode();
                }}
              >
                {downloading ? <LoadingOutlined /> : <DownloadOutlined />}
                <span>{downloading ? '下载中' : downloadMode ? '取消选择' : '下载'}</span>
              </button>
          </>
        </div>
      </header>
      )}

      {!data ? (
        loading ? (
        <div className="drama-body drama-body-loading" role="status" aria-label="正在加载短剧">
          <div className="drama-main">
            <div className="drama-player drama-player-skeleton" aria-hidden="true" />
            <div className="drama-skeleton-info" aria-hidden="true">
              <i className="drama-skeleton-line wide" />
              <i className="drama-skeleton-line" />
              <i className="drama-skeleton-line short" />
            </div>
          </div>
          <aside className="drama-eps drama-eps-skeleton" aria-hidden="true">
            <i className="drama-skeleton-line short" />
            <div className="drama-skeleton-episodes">
              {Array.from({ length: 18 }, (_, index) => <i key={index} />)}
            </div>
          </aside>
        </div>
        ) : (
        <div className="empty-state">
          <p>{error || '这部剧暂时打不开'}</p>
          <button className="btn-primary" style={{ marginTop: 12 }} onClick={() => setRetryKey((v) => v + 1)}>
            重试
          </button>
        </div>
        )
      ) : (
        <div
          key="body"
          className={`drama-body${leftViewOpen && centeredLeftPan ? ' is-left-view-open' : ''}`}
          style={leftViewOpen && centeredLeftPan && leftViewShift > 0
            ? { '--left-view-shift': `${leftViewShift}px` } as CSSProperties
            : undefined}
        >
          {leftViewOpen && centeredLeftPan && (
            <div
              className="drama-left-view-backdrop"
              aria-hidden="true"
              onClick={(event) => {
                event.stopPropagation();
                closeLeftView();
              }}
            />
          )}
          {theater && (
            <div
              key="left-group"
              className={`drama-left-group${leftPanelExpanded ? ' is-open' : ''}`}
              id="drama-left-group"
              aria-label="剧目信息与简介"
              onClick={(event) => {
                if ((event.target as Element).closest('button, a, input, textarea, select')) return;
                if (centeredLeftPan) {
                  if (!leftViewOpen) openLeftView();
                  return;
                }
                if (isFullscreen || !autoExplore || wideExploreClosed) return;
                setWideExploreClosed(true);
              }}
              onPointerEnter={() => wakeFullscreenSide()}
              onPointerMove={() => wakeFullscreenSide(true)}
              onPointerDown={() => wakeFullscreenSide()}
            >
<aside
                    id="drama-left-panel"
                    className={`drama-left-panel${leftPanelExpanded ? ' is-open' : ''}`}
                    aria-label="剧目功能与简介"
                    onPointerEnter={() => wakeFullscreenSide()}
                    onPointerMove={() => wakeFullscreenSide(true)}
                    onPointerDown={() => wakeFullscreenSide()}
                    onClick={(event) => {
                      // 页面全宽时点左边卡片空白处收起探索卡，画面挤回来
                      if ((event.target as Element).closest('button, a, input, textarea, select')) return;
                      if (centeredLeftPan) {
                        event.stopPropagation();
                        if (!leftViewOpen) openLeftView();
                        return;
                      }
                      if (isFullscreen || !autoExplore || wideExploreClosed) return;
                      setWideExploreClosed(true);
                    }}
                  >
              {(downloadNotice || downloadError || error || videoError) && (
                <div className="drama-panel-notes">
                  {downloadNotice && <p className="drama-panel-note">{downloadNotice}</p>}
                  {downloadError && <p className="drama-panel-note warn">{downloadError}</p>}
                  {(error || videoError) && (
                    <p className="drama-panel-note warn">{videoError || error}</p>
                  )}
                </div>
              )}
              <div className="drama-panel-head">
                <h1 className="drama-panel-title" title={data.title}>{data.title}</h1>
                <div className="drama-panel-cover">
                  {data.cover ? (
                    <DramaCover src={data.cover} alt={data.title} />
                  ) : (
                    <span className="drama-panel-cover-empty" />
                  )}
                </div>
                <div className="drama-panel-meta" role="group" aria-label="剧目数据">
                  <p className="drama-meta-line drama-meta-facts">
                    {metaFacts.map((item, i) => (
                      <span key={`${i}-${item}`} className="drama-meta-item">{item}</span>
                    ))}
                  </p>
                  <p className="drama-meta-line drama-meta-stats">
                    {metaStats.map((item, i) => (
                      <span key={`${i}-${item}`} className={`drama-meta-item${i === 0 ? ' is-current' : ''}`}>{item}</span>
                    ))}
                  </p>
                </div>
              </div>
              {data.intro && (
                <section className="drama-panel-intro" aria-label="简介">
                  <p>{data.intro}</p>
                </section>
              )}
            </aside>
            </div>
          )}
          <div
            key="main"
            ref={mainRefCallback}
            className="drama-main"
            onPointerEnter={theater ? () => wakeChrome() : undefined}
            onPointerMove={theater ? () => wakeChrome(true) : undefined}
            onPointerDown={theater ? () => wakeChrome() : undefined}
            onPointerLeave={theater ? hideChrome : undefined}
          >
            <div
              key="player"
              ref={playerRef}
              className={`drama-player${portrait ? ' portrait' : ''}${isFullscreen ? ' fullscreen' : ''}${episodesOpen ? ' episodes-open' : ''}${dragging ? ' is-dragging' : ''}${narrowMode ? ' narrow-mode' : ''}`}
              onPointerDown={onPlayerPointerDown}
              onPointerMove={onPlayerPointerMove}
              onPointerUp={onPlayerPointerUp}
              onPointerCancel={onPlayerPointerCancel}
              onTouchStart={onPlayerTouchStart}
              onTouchEnd={onPlayerTouchEnd}
              onClick={onPlayerClick}
              onDoubleClick={onPlayerDoubleClick}
            >
              <div
                className="drama-drag-offset"
                style={dragOffsetY !== 0 ? { transform: `translateY(${dragOffsetY}px)` } : undefined}
              >
                <div ref={stageRef} className="drama-media-stage" />
              </div>
              {episodeIntro && (
                <div
                  key={episodeIntro.key}
                  className="drama-episode-intro"
                  aria-live="polite"
                  style={{ '--drama-intro-duration': `${episodeIntro.durationMs}ms` } as CSSProperties}
                >
                  <span>第 {episodeIntro.index} 集</span>
                </div>
              )}
              {seriesActive && (
                <div className="drama-series-badge" role="status">
                  全剧连播 · 第 {seriesState?.episodeNumber || data.index} / 共 {totalEpisodes} 集
                  {seriesState?.episodeTitle ? ` · ${seriesState.episodeTitle}` : ''}
                </div>
              )}
              {seriesActive && shouldHintOnlineSeriesOffline(offlineMode, !!data.offline, downloaded.size, data.episodes.length) && (
                <div className="drama-series-offline-hint" role="note">
                  在线全剧若在新集开头卡顿，可先整季离线下载，再到「离线内容」卡片点「离线全剧」
                </div>
              )}
              {seriesActive && seriesUnlockIndex != null && (() => {
                const eps = toSeriesEpisodes(data);
                const ep = eps[seriesUnlockIndex];
                if (!ep) return null;
                const prevUnlocked = eps.slice(0, seriesUnlockIndex).reverse().find((item) => !item.needUnlock);
                return (
                  <div
                    className="drama-series-unlock"
                    role="dialog"
                    aria-label="剧集未解锁"
                    onClick={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                  >
                    <div className="drama-series-unlock-card">
                      <p className="drama-series-unlock-title">第 {ep.index} 集需解锁后继续观看</p>
                      <p className="drama-series-unlock-note">该集需在官方 App 内解锁；本播放器不提供解锁或付费入口，解锁后可回来继续观看。</p>
                      {(error || seriesError) && <p className="drama-series-unlock-note">{seriesError || error}</p>}
                      <div className="drama-series-unlock-actions">
                        <button
                          type="button"
                          className="drama-series-unlock-btn primary"
                          onClick={() => {
                            setError('');
                            setSeriesError('');
                            const engine = seriesEngineRef.current;
                            if (!engine) return;
                            void engine.playNextUnlocked().then((idx) => {
                              if (idx < 0) setSeriesError('后面没有可播放的剧集了');
                            }).catch((err) => {
                              setSeriesError(humanizeError(err as Error, '跳转失败'));
                            });
                          }}
                        >
                          接着播下一已解锁集
                        </button>
                        {prevUnlocked && (
                          <button
                            type="button"
                            className="drama-series-unlock-btn"
                            onClick={() => {
                              setError('');
                              setSeriesError('');
                              seekSeriesEpisode(prevUnlocked.videoId, { localSec: 0, lockMode: 'reject' });
                            }}
                          >
                            返回上一已解锁集
                          </button>
                        )}
                        <button
                          type="button"
                          className="drama-series-unlock-btn"
                          onClick={() => {
                            setError('');
                            setSeriesError('');
                            handleTogglePlayMode();
                          }}
                        >
                          切回分集播放
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })()}
              {seriesActive && seriesState?.ended && seriesUnlockIndex == null && (
                <div
                  className="drama-series-unlock"
                  role="dialog"
                  aria-label="本季已播完"
                  onClick={(event) => event.stopPropagation()}
                  onPointerDown={(event) => event.stopPropagation()}
                >
                  <div className="drama-series-unlock-card">
                    <p className="drama-series-unlock-title">本季已播完</p>
                    <div className="drama-series-unlock-actions">
                      <button
                        type="button"
                        className="drama-series-unlock-btn primary"
                        onClick={() => {
                          const engine = seriesEngineRef.current;
                          if (!engine) return;
                          void engine.seekGlobal(0).then(() => engine.play()).catch((err) => {
                            setSeriesError(humanizeError(err as Error, '全剧跳转失败'));
                          });
                        }}
                      >
                        重播本季
                      </button>
                      {nextSeason && (
                        <button type="button" className="drama-series-unlock-btn" onClick={() => goNextSeason()}>
                          播放下一季
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}
              {seriesActive && seriesError && seriesUnlockIndex == null && !seriesState?.ended && (
                <div
                  className="drama-series-unlock"
                  role="alert"
                  onClick={(event) => event.stopPropagation()}
                  onPointerDown={(event) => event.stopPropagation()}
                >
                  <div className="drama-series-unlock-card">
                    <p className="drama-series-unlock-title">全剧播放出错</p>
                    <p className="drama-series-unlock-note">{seriesError}</p>
                    <div className="drama-series-unlock-actions">
                      <button
                        type="button"
                        className="drama-series-unlock-btn primary"
                        onClick={() => {
                          setSeriesError('');
                          const engine = seriesEngineRef.current;
                          if (!engine) return;
                          engine.retryProducer();
                          engine.play();
                        }}
                      >
                        重试
                      </button>
                      <button
                        type="button"
                        className="drama-series-unlock-btn"
                        onClick={() => {
                          patchDramaPlayerPrefs({ playMode: 'episode' });
                          setPlayMode('episode');
                        }}
                      >
                        切回分集播放
                      </button>
                    </div>
                  </div>
                </div>
              )}
              <DramaControls
                videoRef={videoRef}
                data={data}
                portrait={portrait}
                playerFullscreen={isPlayerFullscreen}
                inPageFullscreen={isInPageFullscreen}
                resolutions={resolutions}
                quality={quality}
                effectiveQuality={effectiveQuality || data.defaultResolution || '当前片源'}
                cachedQualities={cachedQualities}
                autoCached={cachedAny}
                onQualityChange={changeQuality}
                qualityLoading={qualityLoading}
                qualityError={qualityError}
                onRefreshResolutions={() => setQualityRetryKey((value) => value + 1)}
                onTogglePlayerFullscreen={togglePlayerFullscreen}
                onToggleInPageFullscreen={toggleInPageFullscreen}
                onTogglePortrait={togglePortraitMode}
                onSwitch={(videoId) => {
                  if (seriesActiveRef.current && seriesEngineRef.current) {
                    seekSeriesEpisode(videoId, { localSec: 0, lockMode: 'engine' });
                    return;
                  }
                  playEpisode(videoId);
                }}
                seriesMode={seriesActive}
                seriesVideoId={seriesState?.episodeVideoId || data.videoId}
                seriesIndex={seriesState?.episodeNumber || data.index}
                seriesTitle={seriesState?.episodeTitle || ''}
                seriesEpisodeOffset={seriesState?.episodeStart || 0}
                seriesEpisodeDuration={seriesState?.episodeDuration || 0}
                seriesTotalDuration={seriesState?.duration || 0}
                onSeriesSeek={(sec) => {
                  // 主窗全剧原生 PiP 激活时，隐藏主引擎不是播放权威；进度由 PiP 窗口自有控件驱动。
                  if (!pipMode && nativePipActiveRef.current) return;
                  const engine = seriesEngineRef.current;
                  if (!engine) return;
                  void engine.seekGlobal(sec).catch((err) => setSeriesError(humanizeError(err as Error, '全剧跳转失败')));
                }}
                playMode={playMode}
                onTogglePlayMode={handleTogglePlayMode}
                onPlayingChange={setPlayingNow}
                pinned={episodesOpen}
                onPanelOpenChange={setPlayerPanelOpen}
                onOpenEpisodes={theater ? () => {
                  setShortcutTipsOpen(false);
                  setEpisodesOpen(true);
                } : undefined}
                liked={liked}
                likeBusy={likeBusy}
                onToggleLike={() => void toggleDramaLike()}
                onOpenComments={() => setCommentOpen(true)}
                favorite={isFav}
                favoriteBusy={favoriteBusy}
                onToggleFavorite={() => void toggleFavorite()}
                likeCount={likeCount}
                commentCount={epCommentCount}
                novelTitle={data.book?.title || ''}
                onOpenNovel={novelTarget ? () => nav(novelTarget) : undefined}
                commentOpen={danmakuRowOpen}
                onCommentOpenChange={setDanmakuRowOpen}
                downloading={downloading}
                onDownload={() => {
                  if (downloading) nav('/downloads');
                  else enterDownloadMode();
                }}
                leftSideVisible={fullLeftVisible}
                rightSideVisible={fullRightVisible}
                onToggleLeftSide={isFullscreen ? () => setFullLeftVisible((value) => !value) : undefined}
                onToggleRightSide={isFullscreen ? () => setFullRightVisible((value) => !value) : undefined}
                pipActive={nativePipBridge ? nativePipActive : (videoPipActive || pipModeState === 'inpage')}
                pipOwnsPlayback={nativePipBridge ? nativePipActive : pipModeState === 'inpage'}
                onTogglePip={nativePipBridge ? toggleNativePip : toggleBrowserPip}
                onPlaybackPrefsChange={nativePipBridge && nativePipActive ? (patch) => {
                  (window as unknown as { goPipCommand?: (payload: string) => void }).goPipCommand?.(
                    JSON.stringify({ type: 'prefs', ...patch }),
                  );
                } : undefined}
              />
              {!playingNow && !switching && !preparing && (
                <div className="drama-mobile-bigplay" aria-hidden="true">
                  <PlayTriangleIcon />
                </div>
              )}
              {(switching || preparing) && showLoading && (
                <div className="drama-player-mask">
                  <div className="drama-prep" role="status" aria-live="polite">
                    <InlineLoading inline text={prepLabel} className="drama-prep-loading" />
                    {prepValue !== undefined && (
                      <ProgressBar className="drama-prep-bar" value={prepValue} tone="sweep" />
                    )}
                  </div>
                </div>
              )}
              {!episodesOpen && (
                <div className="drama-ep-rail" role="group" aria-label="切换剧集与横竖屏">
                  <button
                    type="button"
                    className="drama-ep-rail-btn"
                    title="上一集"
                    aria-label="上一集"
                    disabled={!prevEpisode || (!seriesActive && prevEpisode.needUnlock)}
                    onClick={() => switchEpisodeByStep(-1)}
                  >
                    <UpOutlined />
                  </button>
                  <span className="drama-ep-rail-count" aria-label={`第 ${data.index} 集，共 ${totalEpisodes} 集`}>
                    {data.index}/{totalEpisodes}
                  </span>
                  <button
                    type="button"
                    className="drama-ep-rail-btn"
                    title="下一集"
                    aria-label="下一集"
                    disabled={(!nextEpisode && !nextSeason) || (!seriesActive && !!nextEpisode?.needUnlock)}
                    onClick={() => switchEpisodeByStep(1)}
                  >
                    <DownOutlined />
                  </button>
                  <button
                    type="button"
                    className="drama-ep-rail-btn drama-ep-rail-mode"
                    title={portrait ? '切换到横屏模式' : '切换到竖屏模式'}
                    aria-label={portrait ? '切换到横屏模式' : '切换到竖屏模式'}
                    onClick={togglePortraitMode}
                  >
                    <SwapOutlined />
                  </button>
                </div>
              )}
            </div>

            {theater && episodesOpen && (
              <div className="drama-inplayer-eps">
                <button
                  type="button"
                  className="drama-inplayer-scrim"
                  aria-label="关闭选集"
                  tabIndex={-1}
                  onClick={(event) => {
                    event.stopPropagation();
                    setEpisodesOpen(false);
                    setShortcutTipsOpen(false);
                  }}
                />
                {renderEpisodesDrawer(data, ' theater-sheet')}
              </div>
            )}

            {theater && (
              <>
                <div className="drama-mobile-top">
                  <button
                    type="button"
                    className="drama-mobile-back"
                    onClick={goBack}
                    aria-label="返回"
                    title="返回"
                  >
                    <ChevronLeftIcon />
                  </button>
                  <span className="drama-mobile-ep">第 {data.index} 集</span>
                  <button
                    type="button"
                    className="drama-mobile-more-btn"
                    aria-label="更多"
                    title="更多"
                    aria-haspopup="dialog"
                    aria-expanded={mobileMoreOpen}
                    onClick={() => setMobileMoreOpen(true)}
                  >
                    <DotsVerticalIcon />
                  </button>
                </div>

                <div className="drama-mobile-rail" role="group" aria-label="收藏、评论、点赞与下载">
                  <button
                    type="button"
                    className={`drama-mobile-act${isFav ? ' fav-on' : ''}`}
                    title={isFav ? '取消收藏' : '收藏这部剧'}
                    aria-pressed={isFav}
                    disabled={favoriteBusy}
                    onClick={() => void toggleFavorite()}
                  >
                    {favoriteBusy ? <LoadingOutlined /> : <StarSolidIcon />}
                    <span>{isFav ? '已收藏' : '收藏'}</span>
                  </button>
                  <button
                    type="button"
                    className="drama-mobile-act"
                    title="评论"
                    onClick={() => setCommentOpen(true)}
                  >
                    <CommentSolidIcon />
                    <span>{epCommentCount != null ? commentCountText(epCommentCount) : '评论'}</span>
                  </button>
                  <button
                    type="button"
                    className={`drama-mobile-act${liked ? ' fav-on' : ''}`}
                    title={liked ? '取消点赞' : '点赞这一集'}
                    aria-pressed={liked}
                    disabled={likeBusy}
                    onClick={() => void toggleDramaLike()}
                  >
                    {likeBusy ? <LoadingOutlined /> : liked ? <LikeFilled /> : <LikeOutlined />}
                    <span>点赞</span>
                  </button>
                  <button
                    type="button"
                    className="drama-mobile-act"
                    title={downloading ? '下载任务' : '离线下载'}
                    onClick={() => {
                      if (downloading) nav('/downloads');
                      else enterDownloadMode();
                    }}
                  >
                    {downloading ? <LoadingOutlined /> : <DownloadSolidIcon />}
                    <span>{downloading ? '下载中' : '下载'}</span>
                  </button>
                </div>

                <div className="drama-mobile-info">
                  {novelTarget && (
                    <button
                      type="button"
                      className="drama-mobile-source"
                      title={novelLabel}
                      onClick={() => nav(novelTarget)}
                    >
                      <span className="drama-mobile-source-icon"><BookOpenIcon /></span>
                      <span className="drama-mobile-source-text">
                        {data.book?.title
                          ? `原著《${data.book.title}》`
                          : (novelChapterNo > 0 ? '原著' : novelLabel)}
                      </span>
                      {novelChapterNo > 0 && (
                        <span className="drama-mobile-source-chapter">第 {novelChapterNo} 章</span>
                      )}
                      <ChevronRightIcon />
                    </button>
                  )}
                  <button
                    type="button"
                    className="drama-mobile-name"
                    title="查看剧目信息"
                    onClick={() => setMobileInfoOpen(true)}
                  >
                    <span>{data.title}</span>
                    <ChevronRightIcon />
                  </button>
                  <button
                    type="button"
                    className={`drama-mobile-danmaku${danmakuRowOpen ? ' on' : ''}`}
                    title="弹幕"
                    aria-label="打开弹幕输入框"
                    aria-pressed={danmakuRowOpen}
                    onClick={() => setDanmakuRowOpen((v) => !v)}
                  >
                    弹
                  </button>
                  {data.intro && (
                    <button
                      type="button"
                      className="drama-mobile-intro"
                      title="展开简介"
                      onClick={() => setMobileInfoOpen(true)}
                    >
                      <span>{data.intro}</span>
                      <em>展开</em>
                    </button>
                  )}
                </div>

                <div className="drama-mobile-dock">
                  <button
                    type="button"
                    className="drama-mobile-pick"
                    title="选集"
                    aria-label={`选集，当前第 ${data.index} 集，共 ${totalEpisodes} 集`}
                    onClick={() => {
                      setShortcutTipsOpen(false);
                      setEpisodesOpen(true);
                    }}
                  >
                    <span className="drama-mobile-pick-text">
                      选集 · {data.status || '连载中'} · 第 {data.index} / {totalEpisodes} 集
                    </span>
                    <ChevronUpIcon />
                  </button>
                  <button
                    type="button"
                    className="drama-mobile-fs"
                    title={narrowMode && isInPageFullscreen ? '退出全屏' : '全屏'}
                    aria-label={narrowMode && isInPageFullscreen ? '退出全屏' : '全屏'}
                    aria-pressed={narrowMode ? isInPageFullscreen : isPlayerFullscreen}
                    onClick={() => {
                      // 窄屏（短剧模式）只有这颗全屏钮可达：它跟着合成状态走，已全屏时点就是退出，不另开一套状态
                      if (narrowMode) {
                        toggleInPageFullscreen();
                        return;
                      }
                      togglePlayerFullscreen();
                    }}
                  >
                    <ExpandIcon />
                  </button>
                </div>

                {mobileMoreOpen && (
                  <div className="drama-mobile-sheet" role="dialog" aria-modal="true" aria-label="更多操作">
                    <button
                      type="button"
                      className="drama-mobile-sheet-scrim"
                      aria-label="关闭"
                      tabIndex={-1}
                      onClick={() => setMobileMoreOpen(false)}
                    />
                    <div className="drama-mobile-sheet-panel">
                      <header className="drama-mobile-sheet-head">
                        <h3>更多操作</h3>
                        <button
                          type="button"
                          className="drama-mobile-sheet-close"
                          aria-label="关闭"
                          onClick={() => setMobileMoreOpen(false)}
                        >
                          <CloseIcon />
                        </button>
                      </header>
                      <div className="drama-mobile-tiles">
                        <button
                          type="button"
                          className={`drama-mobile-tile${isFav ? ' fav-on' : ''}`}
                          disabled={favoriteBusy}
                          onClick={() => {
                            setMobileMoreOpen(false);
                            void toggleFavorite();
                          }}
                        >
                          {favoriteBusy ? <LoadingOutlined /> : <StarSolidIcon />}
                          <span>{isFav ? '取消收藏' : '收藏'}</span>
                        </button>
                        <button
                          type="button"
                          className="drama-mobile-tile"
                          onClick={() => {
                            setMobileMoreOpen(false);
                            setCommentOpen(true);
                          }}
                        >
                          <CommentSolidIcon />
                          <span>评论</span>
                        </button>
                        {switchCount > 1 && (
                          <button
                            type="button"
                            className="drama-mobile-tile"
                            onClick={() => {
                              setMobileMoreOpen(false);
                              setSwitchOpen(true);
                            }}
                          >
                            <SwapIcon />
                            <span>切换改编剧</span>
                          </button>
                        )}
                        {novelTarget && (
                          <button
                            type="button"
                            className="drama-mobile-tile"
                            onClick={() => {
                              setMobileMoreOpen(false);
                              nav(novelTarget);
                            }}
                          >
                            <BookOpenIcon />
                            <span>{novelChapterNo > 0 ? `原著 第${novelChapterNo}章` : '原著'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="drama-mobile-tile"
                          onClick={() => {
                            setMobileMoreOpen(false);
                            if (downloading) nav('/downloads');
                            else enterDownloadMode();
                          }}
                        >
                          <DownloadSolidIcon />
                          <span>{downloading ? '下载任务' : '离线下载'}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {mobileInfoOpen && (
                  <div className="drama-mobile-sheet" role="dialog" aria-modal="true" aria-label="剧目信息">
                    <button
                      type="button"
                      className="drama-mobile-sheet-scrim"
                      aria-label="关闭"
                      tabIndex={-1}
                      onClick={() => setMobileInfoOpen(false)}
                    />
                    <div className="drama-mobile-sheet-panel drama-mobile-info-panel">
                      <header className="drama-mobile-sheet-head">
                        <h3>{data.title}</h3>
                        <button
                          type="button"
                          className="drama-mobile-sheet-close"
                          aria-label="关闭"
                          onClick={() => setMobileInfoOpen(false)}
                        >
                          <CloseIcon />
                        </button>
                      </header>
                      <p className="drama-mobile-info-meta">{sub}</p>
                      {data.intro && (
                        <div className="drama-mobile-info-body">
                          <h4>简介</h4>
                          <p>{data.intro}</p>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}

            {!theater && downloadNotice && <p className="drama-download-notice">{downloadNotice}</p>}
            {!theater && downloadError && <p className="drama-warn">{downloadError}</p>}
            {!theater && (error || videoError) && <p className="drama-warn">{videoError || error}</p>}

            {!theater && data.intro && (
              <div className="drama-info">
                <h2>简介</h2>
                <p className="drama-intro">{data.intro}</p>
              </div>
            )}
          </div>

          

        </div>
      )}

      {data && !theater && (isFullscreen || portrait) && episodesOpen && (
        <>
          <div
            className="drama-fs-backdrop"
            aria-hidden="true"
            onClick={(event) => {
              event.stopPropagation();
              setEpisodesOpen(false);
              setShortcutTipsOpen(false);
            }}
          />
          {renderEpisodesDrawer(data)}
        </>
      )}

      <ConfigProvider theme={antdDramaTheme}>
        <Drawer
          open={switchOpen}
          placement="right"
          width="min(420px, 92vw)"
          title={(
            <div className="drama-switch-head">
              <span>改编剧</span>
              <span className="drama-switch-count">{switchCount} 部</span>
            </div>
          )}
          onClose={() => setSwitchOpen(false)}
          className="drama-switch-drawer"
          styles={{
            content: {
              ...themeVars,
              background: themeVars['--bg-primary'],
              color: themeVars['--text-primary'],
            },
            header: {
              background: themeVars['--bg-primary'],
              color: themeVars['--text-primary'],
              borderBottomColor: themeVars['--border'],
            },
            body: {
              background: themeVars['--bg-primary'],
              color: themeVars['--text-primary'],
            },
          }}
        >
          <div className="drama-switch-layout">
            {switchSeriesGroups.length > 0 && (
              <section className="drama-switch-section">
                <div className="drama-switch-section-title">系列剧</div>
                {switchSeriesGroups.map((group) => (
                  <section className="drama-switch-series" key={group.key || group.base}>
                    <div className="drama-switch-series-head">
                      <div className="drama-switch-series-title">
                        <span className="drama-switch-series-prefix">系列剧 ·</span>
                        <span>{group.title}</span>
                      </div>
                      <div className="drama-switch-series-meta">
                        {group.latestSeason ? `连载至${group.latestSeason}` : ''} · 共{group.items.length}部
                      </div>
                    </div>
                    <div className="drama-switch-season-row themed-hscroll">
                      {group.items.map((it) => {
                        const current = it.seriesId === currentSeriesId;
                        const season = dramaSeasonLabelOf(it);
                        return (
                          <button
                            key={it.seriesId}
                            type="button"
                            className={`drama-switch-season-card${current ? ' current' : ''}`}
                            title={`${it.title} · ${it.seriesId}`}
                            onClick={() => {
                              if (!current) openAdaptation(it);
                            }}
                          >
                            <span className="drama-switch-season-cover">
                              {it.cover ? (
                                <DramaCover src={it.cover} alt={it.title} />
                              ) : (
                                <span className="drama-switch-cover-empty" />
                              )}
                              {season && <i className="drama-switch-season-tag">{season}</i>}
                              {it.isMain && <i className="drama-switch-main">主改编</i>}
                            </span>
                            <span className="drama-switch-season-count">
                              {it.episodeCount > 0 ? `共${it.episodeCount}集` : '短剧'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </section>
            )}

            {switchLayout.other.length > 0 && (
              <section className="drama-switch-section">
                <div className="drama-switch-section-title">其他改编</div>
                <div className="category-tabs drama-switch-filters" role="group" aria-label="其他改编类型筛选">
                  {availableKinds.map(({ key, label }) => (
                    <button
                      key={key}
                      type="button"
                      className={`category-tab${effectiveOtherKind === key ? ' active' : ''}`}
                      aria-pressed={effectiveOtherKind === key}
                      onClick={() => setOtherKind(key)}
                    >
                      {label}
                      <span className="tab-count">{otherCounts[key]}</span>
                    </button>
                  ))}
                </div>
                {visibleOther.length > 0 ? (
                  <div className="drama-switch-other-list">
                  {visibleOther.map((it) => {
                    const current = it.seriesId === currentSeriesId;
                    const kind = adaptationKind(it);
                    const meta = isAudiobookAdaptation(it)
                      ? `${kind} · 更新至${it.episodeCount}章`
                      : `${kind} · ${it.episodeCount > 0 ? `共${it.episodeCount}集` : '改编'}`;
                    return (
                      <button
                        key={it.seriesId}
                        type="button"
                        className={`drama-switch-other-card${current ? ' current' : ''}`}
                        title={`${it.title} · ${it.seriesId}`}
                        onClick={() => {
                          if (!current) openAdaptation(it);
                        }}
                      >
                        <span className="drama-switch-other-cover">
                          {it.cover ? (
                            <DramaCover src={it.cover} alt={it.title} />
                          ) : (
                            <span className="drama-switch-cover-empty" />
                          )}
                          <i className="drama-switch-kind-badge">{kind}</i>
                          {it.isMain && <i className="drama-switch-main">主改编</i>}
                          {current && (
                            <span className="drama-switch-current">
                              <i className="drama-switch-dot" />
                              正在播放
                            </span>
                          )}
                        </span>
                        <span className="drama-switch-other-info">
                          <span className="drama-switch-other-title">{it.title}</span>
                          <span className="drama-switch-other-meta">
                            {meta}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                  </div>
                ) : (
                  <div className="drama-switch-other-empty">该分类暂无改编</div>
                )}
              </section>
            )}
          </div>
        </Drawer>
      </ConfigProvider>

      {data && theater && (
          <aside
            key="explore"
            className={`drama-right-card${exploreExpanded ? ' is-open' : ''}${autoExplore ? ' is-auto' : ''}`}
            aria-label={exploreExpanded ? '更多短剧' : '展开更多短剧'}
            role={exploreExpanded ? undefined : 'button'}
            tabIndex={exploreExpanded ? -1 : 0}
            onKeyDown={(event) => {
              if (exploreExpanded || (event.key !== 'Enter' && event.key !== ' ')) return;
              event.preventDefault();
              if (autoExplore && !isFullscreen) setWideExploreClosed(false);
              else setRightCardOpen(true);
              setEpisodesOpen(false);
              setShortcutTipsOpen(false);
              setSwitchOpen(false);
            }}
            onClick={() => {
              if (exploreExpanded) return;
              if (autoExplore && !isFullscreen) setWideExploreClosed(false);
              else setRightCardOpen(true);
              setEpisodesOpen(false);
              setShortcutTipsOpen(false);
              setSwitchOpen(false);
            }}
            onPointerEnter={() => wakeFullscreenSide()}
            onPointerMove={() => wakeFullscreenSide(true)}
            onPointerDown={() => wakeFullscreenSide()}
          >
            <span className="drama-right-peek" aria-hidden="true">
              <span className="drama-right-peek-label">探索</span>
              <LeftOutlined />
            </span>
            <div className="drama-right-body" aria-hidden={!exploreExpanded}>
              <header className="drama-rc-head">
                <div className="drama-rc-head-text">
                  <p className="drama-rc-eyebrow">探索</p>
                  <h2 className="drama-rc-title">更多短剧</h2>
                </div>
                {exploreExpanded && (
                  <button
                    type="button"
                    className="drama-rc-close"
                    aria-label="关闭更多短剧"
                    onClick={() => {
                      if (isFullscreen) setFullRightVisible(false);
                      else if (autoExplore) setWideExploreClosed(true);
                      else setRightCardOpen(false);
                    }}
                  >
                    <CloseOutlined />
                  </button>
                )}
              </header>
              <div className="drama-rc-scroll">
                {rightCast.length > 0 && (
                  <section className="drama-rc-section drama-rc-cast-section" aria-label="演职人员">
                    <div className="drama-rc-section-head">
                      <h3>演职人员</h3>
                      <span>{rightCast.length} 位</span>
                    </div>
                    <RcHScroll className="drama-rc-cast-row" label="演职人员">
                      {rightCast.map((person, index) => (
                        <div
                          key={person.id || `${person.name}-${index}`}
                          className="drama-rc-cast"
                          title={`${person.name}${person.role ? ` 饰 ${person.role}` : ''}`}
                        >
                          <span className="drama-rc-avatar">
                            {person.avatar ? (
                              <img
                                src={imageSrc(person.avatar)}
                                alt={person.name}
                                loading="lazy"
                                draggable={false}
                                referrerPolicy="no-referrer"
                              />
                            ) : (
                              <span className="drama-rc-avatar-empty">{person.name.slice(0, 1)}</span>
                            )}
                          </span>
                          <span className="drama-rc-cast-name">{person.name}</span>
                          {person.role && (
                            <span className="drama-rc-cast-role">饰 {person.role}</span>
                          )}
                        </div>
                      ))}
                    </RcHScroll>
                  </section>
                )}
                {rightSeriesGroups.length > 0 && (
                  <section className="drama-rc-section drama-rc-series-section" aria-label="系列剧">
                    <div className="drama-rc-section-head">
                      <h3>系列剧</h3>
                      <span>{rightSeriesGroups.length} 个系列</span>
                    </div>
                    {rightSeriesGroups.map((group) => (
                      <div className="drama-rc-series" key={group.key || group.base}>
                        <div className="drama-rc-series-head">
                          <div className="drama-rc-series-title">
                            <span className="drama-rc-series-prefix">系列</span>
                            <span>{group.title}</span>
                          </div>
                          <span className="drama-rc-series-meta">
                            {group.latestSeason ? `连载至${group.latestSeason} · ` : ''}共{group.items.length}部
                          </span>
                        </div>
                        <RcHScroll label={`${group.title}系列剧`}>
                          {group.items.map((item) => (
                            <button
                              key={item.seriesId}
                              type="button"
                              className="drama-rc-item is-series"
                              title={`${item.title} · ${item.episodeCount > 0 ? `共${item.episodeCount}集` : '短剧'}`}
                              onClick={() => {
                                setRightCardOpen(false);
                                openAdaptation(item);
                              }}
                            >
                              <span className="drama-rc-cover">
                                {item.cover ? (
                                  <DramaCover src={item.cover} alt={item.title} />
                                ) : (
                                  <span className="drama-rc-cover-empty" />
                                )}
                                <i className="drama-rc-season-tag">{dramaSeasonLabelOf(item) || '本季'}</i>
                              </span>
                              <span className="drama-rc-name">{item.title}</span>
                              <span className="drama-rc-sub">
                                {item.episodeCount > 0 ? `共${item.episodeCount}集` : '短剧'}
                              </span>
                            </button>
                          ))}
                        </RcHScroll>
                      </div>
                    ))}
                  </section>
                )}
                {rightOtherAdaptations.length > 0 && (
                  <section className="drama-rc-section drama-rc-other-section" aria-label="其他改编">
                    <div className="drama-rc-section-head">
                      <h3>其他改编</h3>
                      <span>{rightOtherAdaptations.length} 部</span>
                    </div>
                    <RcHScroll label="其他改编">
                      {rightOtherAdaptations.map((item) => (
                        <button
                          key={item.seriesId}
                          type="button"
                          className="drama-rc-item"
                          title={item.title}
                          onClick={() => {
                            setRightCardOpen(false);
                            openAdaptation(item);
                          }}
                        >
                          <span className="drama-rc-cover">
                            {item.cover ? (
                              <DramaCover src={item.cover} alt={item.title} />
                            ) : (
                              <span className="drama-rc-cover-empty" />
                            )}
                          </span>
                          <span className="drama-rc-name">{item.title}</span>
                          <span className="drama-rc-sub">
                            {item.episodeCount > 0 ? `共${item.episodeCount}集` : '短剧'}
                          </span>
                        </button>
                      ))}
                    </RcHScroll>
                  </section>
                )}
                <section className="drama-rc-section drama-rc-recs-section" aria-label="猜你喜欢">
                  <div className="drama-rc-section-head">
                    <h3>猜你喜欢</h3>
                    <span>热播短剧</span>
                  </div>
                  {recStatus === 'error' ? (
                    <div className="drama-rc-state">
                      <span>推荐加载失败</span>
                      <button type="button" onClick={() => setRecStatus('idle')}>重试</button>
                    </div>
                  ) : recStatus === 'done' && rightRecommendations.length === 0 ? (
                    <div className="drama-rc-state">暂时没有更多推荐</div>
                  ) : recStatus === 'loading' || recStatus === 'idle' ? (
                    <div className="drama-rc-row" aria-hidden="true">
                      {[0, 1, 2, 3].map((n) => (
                        <span key={n} className="drama-rc-skeleton" />
                      ))}
                    </div>
                  ) : (
                    <RcHScroll label="猜你喜欢">
                      {rightRecommendations.map((item) => (
                        <button
                          key={item.seriesId}
                          type="button"
                          className="drama-rc-item"
                          title={item.title}
                          onClick={() => {
                            setRightCardOpen(false);
                            nav(`/drama/${item.seriesId}`);
                          }}
                        >
                          <span className="drama-rc-cover">
                            {item.cover ? (
                              <DramaCover src={item.cover} alt={item.title} />
                            ) : (
                              <span className="drama-rc-cover-empty" />
                            )}
                          </span>
                          <span className="drama-rc-name">{item.title}</span>
                          <span className="drama-rc-sub">
                            {[
                              item.episodeCount > 0 ? `全${item.episodeCount}集` : '',
                              item.recText || (item.playCount ? countText(item.playCount, '次播放') : ''),
                            ]
                              .filter(Boolean)
                              .join(' · ') || '短剧'}
                          </span>
                        </button>
                      ))}
                    </RcHScroll>
                  )}
                </section>
              </div>
            </div>
          </aside>
      )}

      {data && (
        <CommentDrawer
          bookId={novelBookId || seriesKey}
          itemId={data.videoId}
          para={null}
          open={commentOpen}
          mode="drama-ep"
          seriesId={seriesKey}
          onClose={() => setCommentOpen(false)}
          onPosted={() => undefined}
          onTotalChange={(kind, total) => {
            if (kind === 'ep') setEpCommentCount(Math.max(0, total));
            else setSeriesCommentCount(Math.max(0, total));
          }}
        />
      )}
      {narrationOpen && (
        <NarrationPanel
          open
          starting={narrationStarting}
          onClose={() => setNarrationOpen(false)}
          themeVars={themeVars}
          antdTheme={antdDramaTheme}
        />
      )}
      {data && theater && !episodesOpen && !mobileMoreOpen && !mobileInfoOpen && !downloadMode && (
        <>
          <button
            type="button"
            className={`drama-fs-hotzone${isFullscreen || nativeFullscreen ? ' is-active' : ''}${exploreExpanded ? ' is-side-open' : ''}`}
            aria-label={isFullscreen || nativeFullscreen ? '退出全屏' : '进入全屏'}
            aria-pressed={isFullscreen || nativeFullscreen}
            onClick={toggleWindowFullscreen}
          >
            <span className="drama-fs-hotzone-shade" />
          </button>
          <span className="drama-fs-hotzone-hint" aria-hidden="true">
            {isFullscreen || nativeFullscreen ? '退出全屏' : '全屏'}
          </span>
        </>
      )}
    </div>
  );
}


