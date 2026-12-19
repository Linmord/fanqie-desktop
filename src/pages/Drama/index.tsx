import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeftOutlined,
  BookOutlined,
  DownloadOutlined,
  LoadingOutlined,
  MessageOutlined,
  StarFilled,
  StarOutlined,
  SwapOutlined,
} from '@ant-design/icons';
import { ConfigProvider, Drawer } from 'antd';
import * as api from '@/services/api';
import DramaControls from '@/components/DramaControls';
import CommentDrawer from '@/components/CommentDrawer';
import DramaCover from '@/components/DramaCover';
import ProgressBar from '@/components/ProgressBar';
import InlineLoading from '@/components/InlineLoading';
import NarrationPanel from '@/components/NarrationPanel';
import { useBookshelf } from '@/stores/bookshelf';
import { isDramaJobActive, useDramaDownloads } from '@/stores/dramaDownloads';
import { useSidebarTabs } from '@/stores/tabs';
import { useAccount } from '@/stores/account';
import { useAudio } from '@/stores/audio';
import { useReader } from '@/stores/reader';
import { useTheme } from '@/stores/theme';
import { readerAntdTheme, readerThemeVars } from '@/components/Reader/readerTheme';
import { addDramaWatchSeconds, rememberDramaWatch } from '@/services/dramaLocal';
import { patchAccountState, readAccountState } from '@/services/accountState';
import {
  DRAMA_QUALITY_OPTIONS,
  readDramaQualityPreference,
  writeDramaQualityPreference,
} from '@/services/playbackPrefs';
import { parseDramaTimePoint } from '@/services/dramaParse';
import { pickDramaPlaybackQuality, pickDramaQuality } from '@/services/dramaQuality';
import { taskSpeedText } from '@/services/downloadMetrics';
import { warmDramaCovers } from '@/services/dramaCoverCache';
import {
  loadDramaAdaptations,
  type DramaAdaptation,
} from '@/services/dramaAdaptations';
import {
  DRAMA_ADAPTATION_KINDS,
  dramaAdaptationCategory,
  dramaSeasonLabel,
  isAudiobookAdaptation,
  nextDramaSeason,
  splitDramaAdaptationLayout,
  type DramaAdaptationKind,
} from '@/services/dramaAdaptationGroups';
import type { Book, Chapter, DramaPlay, DramaTimePointEntry, DramaTimePointMap } from '@/types';
import { humanizeError, toastError, toastOk } from '@/utils/toast';

const PROGRESS_STATE_KEY = 'dramaProgress';
const PORTRAIT_STATE_KEY = 'dramaPortrait';
const GESTURE_LOCK_MS = 550;
const SWIPE_MIN_PX = 42;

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

function readPortrait(seriesId: string): boolean | null {
  const saved = readAccountState<Record<string, boolean> | null>(PORTRAIT_STATE_KEY, null);
  const raw = saved && typeof saved === 'object' ? saved[seriesId] : undefined;
  return typeof raw === 'boolean' ? raw : null;
}

function writePortrait(seriesId: string, portrait: boolean) {
  const saved = readAccountState<Record<string, boolean> | null>(PORTRAIT_STATE_KEY, null);
  patchAccountState({
    [PORTRAIT_STATE_KEY]: { ...(saved && typeof saved === 'object' ? saved : {}), [seriesId]: portrait },
  });
}

/** 清晰度偏好按账号保存，不分剧：同一账号选过 1080p，换一部也尽量用 1080p。 */
function readQuality(): string {
  return readDramaQualityPreference();
}

function writeQuality(quality: string) {
  writeDramaQualityPreference(quality);
}

export default function Drama() {
  const { seriesId = '' } = useParams();
  const nav = useNavigate();
  const readerTheme = useReader((s) => s.settings.theme);
  const appDark = useTheme((s) => s.dark);
  const themeVars = useMemo(() => readerThemeVars(readerTheme, appDark), [readerTheme, appDark]);
  const antdDramaTheme = useMemo(() => readerAntdTheme(themeVars), [themeVars]);
  const [data, setData] = useState<DramaPlay | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [switching, setSwitching] = useState(false);
  // 后端要先把片源解密转成 H.264，首次点开要等十几秒，这期间给个明确提示
  const [preparing, setPreparing] = useState(false);
  const [prepProgress, setPrepProgress] = useState<{ stage: string; percent: number } | null>(null);
  const [videoError, setVideoError] = useState('');
  // 主地址放不出来时退到备用地址
  const [useBackup, setUseBackup] = useState(false);
  const [portrait, setPortrait] = useState(false);
  const [favoriteBusy, setFavoriteBusy] = useState(false);
  const [downloadMode, setDownloadMode] = useState(false);
  const [downloadSelected, setDownloadSelected] = useState<Set<string>>(() => new Set());
  const [downloaded, setDownloaded] = useState<Set<string>>(() => new Set());
  const [retryKey, setRetryKey] = useState(0);
  // 评论面板：集评 / 剧评都由面板内的 tab 切，外层只负责开关
  const [commentOpen, setCommentOpen] = useState(false);
  // 播放器全屏是短剧页自己的状态，与壳层窗口全屏分开：
  // 应用已经全屏时进入播放器全屏不切窗口；窗口模式进入时临时借用壳层全屏，退出时只还原本次借用。
  const [fullscreen, setFullscreen] = useState(false);
  const fullscreenSessionRef = useRef<{ nativeWasOn: boolean } | null>(null);
  const fullscreenBusyRef = useRef(false);
  const nativeFullscreenRef = useRef(false);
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
  // 清晰度：'' = 自动（最高档）；设置过的档位会按高度找最接近的一档
  const [quality, setQuality] = useState(readQuality);
  const [downloadQuality, setDownloadQuality] = useState(readQuality);
  const downloadPreferenceRef = useRef(downloadQuality);
  downloadPreferenceRef.current = downloadQuality;
  const [qualityLoading, setQualityLoading] = useState(false);
  const [qualityError, setQualityError] = useState('');
  const [qualityRetryKey, setQualityRetryKey] = useState(0);
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine);
  // 切清晰度/补到清晰度列表时会重建 src，同集换源前记下进度，metadata 就绪后 seek 回去
  const pendingSeekRef = useRef<number | null>(null);
  const qualityFallbackRef = useRef('');
  const loadedStreamRef = useRef('');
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
      current: id === currentSeriesId,
      main: id === novelMap?.seriesIds?.[0],
    }));
  })();
  const switchCount = switchOptions.length;
  const switchLayout = splitDramaAdaptationLayout(switchOptions.map((item, i) => ({
    seriesId: item.seriesId,
    cover: item.cover,
    title: item.label,
    episodeCount: item.episodes,
    contentType: item.contentType,
    videoPlatform: item.videoPlatform,
    videoCategory: item.videoCategory,
    dramaType: item.dramaType,
    playable: true,
    isMain: item.main,
    order: i,
  })));
  // 真正的下一季要按详情返回的稳定 seriesId 查；抽屉里的封面候选可能在列表还没探活完成时
  // 只有临时 label 而没有正确 title，那种列表不能拿来自动跳季。
  const seriesLayout = useMemo(() => splitDramaAdaptationLayout(switchItems), [switchItems]);
  const nextSeason = nextDramaSeason(seriesLayout, currentSeriesId);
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
  const effectiveQuality = pickDramaPlaybackQuality(resolutions, quality);
  const fallbackQuality = resolutions.find((item) => item.default)?.label || data?.defaultResolution || '';
  const streamSrc = data
    ? (!online || !effectiveQuality
      ? `/drama-stream/${encodeURIComponent(data.videoId)}`
      : `/drama-stream/${encodeURIComponent(data.videoId)}?q=${encodeURIComponent(effectiveQuality)}`)
    : '';
  const videoSrc = useBackup && data?.backupUrl ? data.backupUrl : streamSrc;
  const [novelChapters, setNovelChapters] = useState<Chapter[]>([]);
  const savedRef = useRef<Progress | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const playerRef = useRef<HTMLDivElement | null>(null);
  /**
   * 换集时要不要把画中画接着开起来。
   *
   * 以前 <video> 挂了 key={videoId}，换集等于整颗元素重建，画中画窗口必然被关掉。
   * 现在元素复用、只换 src，但浏览器换源时也可能把画中画收掉，所以再记一下
   * 「换集前是不是在画中画里」，新片源能播了自动接回去。
   */
  const pipWanted = useRef(false);
  const mediaActionsRef = useRef<{
    play: () => void;
    pause: () => void;
    previous: () => void;
    next: () => void;
  } | null>(null);
  const activeEpRef = useRef<HTMLButtonElement | null>(null);
  const lastSave = useRef(0);
  const lastCloudSave = useRef(0);
  const watchTick = useRef(0);
  const gestureLock = useRef(0);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const prewarmTimerRef = useRef<number | undefined>(undefined);
  const prewarmGenerationRef = useRef(0);
  const prewarmKeyRef = useRef('');
  // 从上一季最后一集自动续播下一季时，强制下一季从第一集开始，不读取它上次的进度
  const autoFirstSeriesRef = useRef('');
  const seriesKey = data?.seriesId || seriesId;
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
  const startDownloadTask = useDramaDownloads((s) => s.start);
  const stopDownloadTask = useDramaDownloads((s) => s.stop);
  const resumeDownloadTask = useDramaDownloads((s) => s.resume);
  const removeDownloadTask = useDramaDownloads((s) => s.remove);
  const downloading = isDramaJobActive(downloadJob);
  const downloadProgress = downloadJob
    ? {
      done: downloadJob.done,
      failed: downloadJob.failed,
      skipped: downloadJob.skipped,
      total: downloadJob.total,
      index: downloadJob.index,
      percent: downloadJob.percent,
      overall: downloadJob.overall,
      stage: downloadJob.stage,
      speedBps: downloadJob.speedBps,
      etaSec: downloadJob.etaSec,
      quality: downloadJob.quality,
    }
    : null;
  const downloadError = downloadJob?.state === 'error' ? downloadJob.error : '';
  const downloadNotice = downloadJob?.state === 'done' ? downloadJob.message : '';
  const preferredDownloadQuality = pickDramaPlaybackQuality(resolutions, downloadQuality)
    || effectiveQuality
    || data?.defaultResolution
    || '';
  const chosenDownloadQuality = downloadJob?.quality || preferredDownloadQuality;
  const downloadQualityRef = useRef('');
  downloadQualityRef.current = chosenDownloadQuality;
  const downloadQualityValue = downloadQuality ? preferredDownloadQuality : '';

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
    setRetryKey((value) => value + 1);
  }, [currentAccountId]);

  const refreshDownloaded = useCallback(async (videoIds: string[], qualityOverride?: string) => {
    if (!videoIds.length) {
      setDownloaded(new Set());
      return new Set<string>();
    }
    const result = await api.dramaCached(videoIds, qualityOverride ?? downloadQualityRef.current);
    const next = new Set(result.items.filter((item) => item.cached).map((item) => item.videoId));
    setDownloaded(next);
    return next;
  }, []);

  useEffect(() => {
    if (useBookshelf.getState().items.length) return;
    useBookshelf.getState().load().catch(() => undefined);
  }, []);

  useEffect(() => () => {
    window.clearTimeout(prewarmTimerRef.current);
    prewarmGenerationRef.current += 1;
  }, []);

  useEffect(() => {
    let alive = true;
    void api.isFullScreen().then((on) => {
      if (alive) nativeFullscreenRef.current = on;
    });
    return api.onFullScreenChange((on) => {
      if (alive) nativeFullscreenRef.current = on;
    });
  }, []);

  const setPlayerFullscreen = useCallback(async (on: boolean) => {
    if (fullscreenBusyRef.current) return;
    fullscreenBusyRef.current = true;
    try {
      if (on) {
        const nativeWasOn = nativeFullscreenRef.current;
        fullscreenSessionRef.current = { nativeWasOn };
        if (!nativeWasOn) await api.setFullScreen(true);
        setFullscreen(true);
      } else {
        const session = fullscreenSessionRef.current;
        fullscreenSessionRef.current = null;
        setFullscreen(false);
        if (session && !session.nativeWasOn) await api.setFullScreen(false);
      }
    } catch {
      if (on) fullscreenSessionRef.current = null;
    } finally {
      fullscreenBusyRef.current = false;
    }
  }, []);

  useEffect(() => () => {
    const session = fullscreenSessionRef.current;
    fullscreenSessionRef.current = null;
    if (session && !session.nativeWasOn) void api.setFullScreen(false).catch(() => undefined);
  }, []);

  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
    };
  }, []);

  // 播放器全屏时按 Esc 只退出播放器；不碰应用窗口全屏。
  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.metaKey || event.ctrlKey || event.altKey) return;
      if ((event.target as HTMLElement | null)?.closest?.('input, textarea')) return;
      event.preventDefault();
      void setPlayerFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullscreen, setPlayerFullscreen]);

  // 打开页面：先挑上次看的那一集，没有就让后端挑第一集能看的
  useEffect(() => {
    let cancelled = false;
    window.clearTimeout(prewarmTimerRef.current);
    prewarmGenerationRef.current += 1;
    prewarmKeyRef.current = '';
    const forceFirst = autoFirstSeriesRef.current === seriesId;
    autoFirstSeriesRef.current = '';
    const saved = forceFirst ? null : readProgress(seriesId);
    savedRef.current = saved;
    setLoading(true);
    setError('');
    setData(null);
    setQualityLoading(false);
    setQualityError('');
    setPortrait(readPortrait(seriesId) === true);
    setDownloadMode(false);
    setDownloadSelected(new Set());
    setDownloaded(new Set());
    setCommentOpen(false);
    setNovelMap(null);
    setNovelChapters([]);
    api
      .dramaPlay(seriesId, saved?.videoId, readQuality())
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
        if (readPortrait(seriesId) == null) {
          setPortrait(res.height > 0 && res.height >= res.width);
        }
      })
      .catch((e: Error) => {
        if (!cancelled) setError(humanizeError(e, '打不开这部剧'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [refreshDownloaded, seriesId, retryKey]);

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

  const downloadedIdsKey = downloadJob?.downloadedIds.join(',') || '';
  useEffect(() => {
    if (!downloadedIdsKey) return;
    const ids = downloadedIdsKey.split(',');
    setDownloaded((current) => {
      const next = new Set(current);
      ids.forEach((id) => next.add(id));
      return next;
    });
  }, [downloadedIdsKey]);

  useEffect(() => {
    if (!data || !downloadJob) return;
    if (downloadJob.state === 'done' || downloadJob.state === 'error' || downloadJob.state === 'canceled') {
      void refreshDownloaded(
        data.episodes.map((episode) => episode.videoId),
        downloadJob.quality || chosenDownloadQuality,
      ).catch(() => undefined);
    }
  }, [preferredDownloadQuality, data?.seriesId, downloadJob?.quality, downloadJob?.state, refreshDownloaded]);

  // 重新打开这部剧时，只要还有下载任务（进行中、暂停或失败），就把选集进度区恢复出来。
  useEffect(() => {
    if (!data || !downloadJob) return;
    if (
      isDramaJobActive(downloadJob)
      || downloadJob.state === 'paused'
      || downloadJob.state === 'canceled'
      || downloadJob.state === 'error'
      || downloadJob.failed > 0
      || downloadJob.failedIds.length > 0
    ) {
      setDownloadMode(true);
    }
  }, [data?.seriesId, downloadJob?.failed, downloadJob?.failedIds.length, downloadJob?.state]);

  // 选集面板自己滚，切集后把当前集滚回可见区域
  useEffect(() => {
    activeEpRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [data?.index]);

  const persistWatch = useCallback((time: number, force = false) => {
    if (!data) return;
    const now = Date.now();
    if (!force && now - lastSave.current < 3000) return;
    lastSave.current = now;
    writeProgress(seriesId, { videoId: data.videoId, index: data.index, time });
    rememberDramaWatch({
      seriesId,
      title: data.title,
      cover: data.cover,
      intro: data.intro,
      index: data.index,
      total: data.episodeCount || data.episodes.length,
      videoId: data.videoId,
      time,
    });
    if (useBookshelf.getState().isInShelf(seriesId)) {
      void useBookshelf.getState().updateProgress(
        seriesId,
        data.videoId,
        `第${data.index}集`,
        data.index - 1,
        data.episodeCount || data.episodes.length,
      ).catch(() => undefined);
    }
    if (!loggedIn) return;
    // 云端 12 秒一次；暂停/切集/播完这类节点用 force 立即上报
    if (!force && now - lastCloudSave.current < 12000) return;
    lastCloudSave.current = now;
    const episodes = data.episodes || [];
    const currentDuration =
      Number(episodes.find((episode) => episode.videoId === data.videoId)?.duration) ||
      Number(videoRef.current?.duration) ||
      0;
    const before = episodes
      .filter((episode) => episode.index < data.index)
      .reduce((sum, episode) => sum + (Number(episode.duration) || 0), 0);
    const all = episodes.reduce((sum, episode) => sum + (Number(episode.duration) || 0), 0);
    const totalSec =
      all || currentDuration * Math.max(1, data.episodeCount || episodes.length);
    api
      .updateVideoCloudProgress(
        seriesId,
        data.videoId,
        data.index,
        Math.round(time * 1000),
        Math.round((before + time) * 1000),
        Math.round(totalSec * 1000),
        data.episodeCount || episodes.length,
      )
      .catch(() => undefined);
  }, [data, seriesId, loggedIn]);

  // 换集：重新要一次播放地址（每次地址都不同，过期也不怕）
  const playEpisode = useCallback(
    (videoId: string) => {
      const v = videoRef.current;
      if (v) persistWatch(v.currentTime, true);
      watchTick.current = 0;
      setSwitching(true);
      setError('');
      // 记下换集前是否在画中画里，新片源 canplay 后自动接回去
      if (document.pictureInPictureElement) pipWanted.current = true;
      void (async () => {
        try {
          // 本地已有成品时直接换源，断网也能切集，不必再问网关要播放地址。
          const checked = await api.dramaCached([videoId], effectiveQuality).catch(() => ({ items: [] }));
          const episode = data?.episodes.find((item) => item.videoId === videoId);
          const cached = checked.items.some((item) => item.videoId === videoId && item.cached);
          if (episode && cached && data) {
            savedRef.current = null;
            setUseBackup(false);
            setPreparing(true);
            setData({
              ...data,
              videoId,
              index: episode.index,
              playUrl: `/drama-stream/${videoId}`,
              backupUrl: '',
              expireAt: 0,
            });
            return;
          }
          const res = await api.dramaPlay(seriesId, videoId, effectiveQuality);
          savedRef.current = null; // 换集不续播，从头放
          setUseBackup(false);
          setPreparing(true);
          setData(res);
        } catch (e) {
          setError(humanizeError(e as Error, '换集失败'));
        } finally {
          setSwitching(false);
        }
      })();
    },
    [data, effectiveQuality, persistWatch, seriesId],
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
    const v = videoRef.current;
    if (v) persistWatch(v.currentTime, true);
    autoFirstSeriesRef.current = nextId;
    nav(`/drama/${encodeURIComponent(nextId)}`);
    return true;
  }, [data?.episodes, data?.videoId, nav, nextSeason, persistWatch, seriesId]);

  // 元数据就绪后才能 seek，太靠前或快到结尾就不折腾了
  const onLoadedMetadata = () => {
    const v = videoRef.current;
    const saved = savedRef.current;
    if (!v || !data) return;
    if (pendingSeekRef.current != null) {
      v.currentTime = pendingSeekRef.current;
      pendingSeekRef.current = null;
    } else if (saved && saved.videoId === data.videoId) {
      const total = v.duration || 0;
      if (saved.time > 3 && total > 0 && saved.time < total - 3) v.currentTime = saved.time;
    }
    // 新打开或刚切集时，元数据就绪即记入历史与书架，不等第一次 timeupdate。
    persistWatch(v.currentTime, true);
  };

  // 切清晰度：同一集换一条带 q 的流，实际换源与进度恢复由 streamSrc effect 统一处理。
  const changeQuality = useCallback((next: string) => {
    qualityFallbackRef.current = '';
    setVideoError('');
    setQuality(next);
    writeQuality(next);
  }, []);

  /**
   * 换集前在画中画里的话，新片源能播了就把小窗接回来。
   *
   * 只接一次：requestPictureInPicture 必须在用户手势里首次触发，
   * 但已经处于画中画授权的页面里再调用一般能成；失败就静默放弃，
   * 用户自己点画中画按钮即可，不要弹错。
   */
  const resumePip = () => {
    const v = videoRef.current;
    if (!v || !pipWanted.current || document.pictureInPictureElement) return;
    pipWanted.current = false;
    const anyVideo = v as HTMLVideoElement & { requestPictureInPicture?: () => Promise<unknown> };
    if (typeof anyVideo.requestPictureInPicture !== 'function') return;
    anyVideo.requestPictureInPicture().catch(() => undefined);
  };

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
    persistWatch(v.currentTime);
  };

  // 换集或首次进页后进入「准备中」，能播了再收起来
  const currentVideoId = data?.videoId;
  useEffect(() => {
    if (!currentVideoId) return;
    setPreparing(true);
    setVideoError('');
  }, [currentVideoId]);

  // 准备/转码进度：/drama-stream 首次会现场解密转码，轮询后端真实百分比
  useEffect(() => {
    if (!currentVideoId || switching || !preparing) {
      setPrepProgress(null);
      return;
    }
    let alive = true;
    const tick = async () => {
      try {
        const query = new URLSearchParams({ videoId: currentVideoId });
        if (effectiveQuality) query.set('q', effectiveQuality);
        const response = await fetch('/drama-progress?' + query.toString(), { cache: 'no-store' });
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
  }, [currentVideoId, effectiveQuality, preparing, switching]);

  // <video> 不再按 videoId 重建（那样画中画必被关掉），只换 src。
  // 但换 src 不会自动重播，这里显式 load + play，保持「换集就接着放」。
  useEffect(() => {
    if (!data) loadedStreamRef.current = '';
  }, [data]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v || !currentVideoId || !videoSrc) return;
    if (loadedStreamRef.current === videoSrc) return;
    const sameEpisode = !!loadedStreamRef.current &&
      loadedStreamRef.current.includes(encodeURIComponent(currentVideoId));
    if (sameEpisode && pendingSeekRef.current == null) {
      pendingSeekRef.current = v.currentTime;
    }
    loadedStreamRef.current = videoSrc;
    setPreparing(true);
    setVideoError('');
    try {
      v.load();
      void v.play().catch(() => undefined);
    } catch {
      /* 自动播放被拦时用户点一下播放键即可 */
    }
  }, [currentVideoId, videoSrc]);

  const nextEpisode = data ? data.episodes.find((e) => e.index === data.index + 1) : undefined;

  useEffect(() => {
    window.clearTimeout(prewarmTimerRef.current);
    prewarmGenerationRef.current += 1;
    prewarmKeyRef.current = '';
    return () => {
      window.clearTimeout(prewarmTimerRef.current);
      prewarmGenerationRef.current += 1;
    };
  }, [data?.videoId, seriesId]);

  const schedulePrewarm = useCallback(() => {
    if (!data || prewarmKeyRef.current === data.videoId) return;
    const future = data.episodes.find((episode) => episode.index > data.index && !episode.needUnlock);
    const nextSeasonId = nextSeason?.seriesId || '';
    // 本季最后一集没有下一集可预热，改预热下一季首集（服务端 DramaPlay 会顺带备好其第二集）
    if (!future && !nextSeasonId) return;
    prewarmKeyRef.current = data.videoId;
    const generation = prewarmGenerationRef.current;
    window.clearTimeout(prewarmTimerRef.current);
    prewarmTimerRef.current = window.setTimeout(() => {
      if (generation !== prewarmGenerationRef.current) return;
      if (future) {
        api.dramaPlay(seriesId, future.videoId, effectiveQuality).catch(() => undefined);
      } else if (nextSeasonId) {
        api.dramaPlay(nextSeasonId, '', effectiveQuality).catch(() => undefined);
      }
    }, 1200);
  }, [data, effectiveQuality, nextSeason?.seriesId, seriesId]);

  const switchEpisodeByStep = useCallback(
    (dir: number) => {
      if (!data || switching) return false;
      const at = data.episodes.findIndex((e) => e.videoId === data.videoId);
      if (at < 0) return false;
      const target = data.episodes[at + dir];
      if (!target) return dir > 0 ? goNextSeason() : false;
      if (target.needUnlock) return false;
      playEpisode(target.videoId);
      return true;
    },
    [data, goNextSeason, playEpisode, switching],
  );

  mediaActionsRef.current = {
    play: () => {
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
        artwork: data.cover ? [{ src: data.cover }] : [],
      });
    } catch {}
  }, [data?.seriesId, data?.videoId, data?.title, data?.index, data?.cover]);

  // 播放器区域滚轮切集。控制条、Popover、滑块上的滚轮留给控件自己。
  useEffect(() => {
    const el = playerRef.current;
    if (!el || !data) return;
    const onWheel = (event: WheelEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('.drama-controls, .ant-popover, .ant-slider, button, input')) return;
      if (Math.abs(event.deltaY) < 8) return;
      event.preventDefault();
      const now = Date.now();
      if (now - gestureLock.current < GESTURE_LOCK_MS) return;
      gestureLock.current = now;
      switchEpisodeByStep(event.deltaY > 0 ? 1 : -1);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [data, switchEpisodeByStep]);

  // 触摸端上下滑，同样给 550ms 防抖；付费集不跳。
  const onPlayerTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (target?.closest('.drama-controls, .ant-popover, .ant-slider, button, input')) {
      touchStart.current = null;
      return;
    }
    const touch = event.touches[0];
    touchStart.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
  };

  const onPlayerTouchEnd = (event: React.TouchEvent<HTMLDivElement>) => {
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
    if (event.detail > 1) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('.drama-controls, .ant-popover, .drama-player-mask, button, input, .ant-slider')) {
      return;
    }
    // 拖拽选字、双击选词也会走到这里，用选区挡一下
    const selection = window.getSelection();
    if (selection && selection.toString().trim()) return;

    const video = videoRef.current;
    if (!video) return;
    // 记下这一下之前的播放状态：万一接着来了第二下（双击），要还原成点之前的样子，
    // 而不是再 toggle 一次——toggle 两次回到原点靠的是状态没被外部改动，不可靠。
    pausedBeforeClick.current = video.paused;
    if (video.paused) void video.play().catch(() => undefined);
    else video.pause();
  };

  const onPlayerDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (target?.closest('.drama-controls, .ant-popover, .drama-player-mask, button, input, .ant-slider')) {
      return;
    }
    event.preventDefault();
    // 把单击那一下切掉的播放状态还原到点之前
    const video = videoRef.current;
    const before = pausedBeforeClick.current;
    if (video && before !== null) {
      if (before && !video.paused) video.pause();
      else if (!before && video.paused) void video.play().catch(() => undefined);
    }
    void setPlayerFullscreen(!fullscreen);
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
        status: data.status,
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

  const selectedDownloadEpisodes = data
    ? data.episodes
      .filter((episode) => !episode.needUnlock && downloadSelected.has(episode.videoId))
      .sort((a, b) => a.index - b.index)
    : [];

  const enterDownloadMode = () => {
    if (!data) return;
    setDownloadMode(true);
    setDownloadSelected(new Set(
      data.episodes
        .filter((episode) => (
          episode.index >= data.index
          && !episode.needUnlock
          && !downloaded.has(episode.videoId)
        ))
        .map((episode) => episode.videoId),
    ));
  };

  const exitDownloadMode = () => {
    if (downloading) return;
    setDownloadMode(false);
    setDownloadSelected(new Set());
  };

  const toggleDownloadEpisode = (videoId: string) => {
    if (downloading || downloaded.has(videoId)) return;
    setDownloadSelected((current) => {
      const next = new Set(current);
      if (next.has(videoId)) next.delete(videoId);
      else next.add(videoId);
      return next;
    });
  };

  const stopDownloads = () => {
    if (seriesKey) stopDownloadTask(seriesKey);
  };

  const changeDownloadQuality = (next: string) => {
    setDownloadQuality(next);
    if (!data) return;
    const qualityNext = pickDramaQuality(resolutions, next)
      || next
      || data.defaultResolution
      || '';
    void refreshDownloaded(data.episodes.map((episode) => episode.videoId), qualityNext)
      .catch(() => undefined);
  };

  const startDownloads = async () => {
    if (!data || downloading || selectedDownloadEpisodes.length === 0) return;
    const episodes = selectedDownloadEpisodes;
    const qualityForDownload = preferredDownloadQuality;
    await startDownloadTask({
      seriesId: seriesKey,
      title: data.title,
      cover: data.cover,
      episodeCount: data.episodeCount || data.episodes.length,
      quality: qualityForDownload,
      episodes: episodes.map((episode) => ({
        videoId: episode.videoId,
        index: episode.index,
        title: episode.title,
      })),
    });
    await refreshDownloaded(
      data.episodes.map((episode) => episode.videoId),
      qualityForDownload,
    ).catch(() => undefined);
  };

  // 播完自动下一集（付费集不自动跳，让用户自己点）
  const onEnded = () => {
    watchTick.current = 0;
    syncMediaPlaybackState();
    if (nextEpisode) {
      if (!nextEpisode.needUnlock) {
        playEpisode(nextEpisode.videoId);
        return;
      }
      const v = videoRef.current;
      if (v) persistWatch(v.currentTime, true);
      return;
    }
    if (goNextSeason()) return;
    const v = videoRef.current;
    if (v) persistWatch(v.currentTime, true);
  };

  const goBack = () => {
    if (Number(window.history.state?.idx || 0) > 0) nav(-1);
    else nav('/', { replace: true });
  };

  // 播放量与追剧数来自详情接口（series_play_cnt / followed_cnt），
  // 之前只取到数据没展示，界面上看不到任何统计。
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
    setNovelMap(null);
    setNovelChapters([]);
    if (!novelBookId) return;
    let alive = true;
    api
      .dramaTimePoint(novelBookId, seriesKey)
      .then((raw) => {
        if (alive) setNovelMap(parseDramaTimePoint(raw));
      })
      .catch(() => {
        if (alive) setNovelMap(null);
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
        if (alive) setNovelChapters(list);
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

  const downloadOverall = downloadJob
    ? Math.min(100, Math.round(downloadJob.overall || (
      ((downloadJob.done + downloadJob.failed + downloadJob.skipped)
        + (downloading && downloadJob.percent > 0 && downloadJob.percent < 100
          ? downloadJob.percent / 100
          : 0))
      / Math.max(1, downloadJob.total) * 100
    )))
    : 0;
  const downloadStageText = (() => {
    if (!downloadJob) return '';
    if (downloadJob.state === 'queued') return '排队中';
    if (downloadJob.state === 'paused') return '已暂停';
    if (downloadJob.state === 'canceled') return '已停止';
    if (downloadJob.state === 'error') return '下载失败';
    if (downloadJob.state === 'done') return downloadJob.failed > 0 ? '部分完成' : '已完成';
    switch (downloadJob.stage) {
      case 'waiting_transcode': return '等待转码';
      case 'transcoding': return '转码中';
      case 'queued': return '排队中';
      default: return '下载中';
    }
  })();
  const downloadRateText = downloading && downloadJob
    ? taskSpeedText(downloadJob.speedBps, downloadJob.etaSec)
    : '';
  const downloadQualityOptions = (() => {
    const options: { value: string; label: string }[] = [];
    const seen = new Set<string>();
    const add = (value: string, label?: string) => {
      if (seen.has(value)) return;
      seen.add(value);
      options.push({ value, label: label ?? (value || '自动（最高）') });
    };
    add('', '自动（最高）');
    resolutions.forEach((item) => add(item.label, item.label));
    DRAMA_QUALITY_OPTIONS.forEach((item) => add(item.value, item.label));
    if (downloadJob?.quality) add(downloadJob.quality, downloadJob.quality);
    return options;
  })();
  const showDownloadPanel = downloadMode || (!!downloadJob && (
    downloading
    || downloadJob.state === 'paused'
    || downloadJob.state === 'canceled'
    || downloadJob.state === 'error'
    || downloadJob.failed > 0
    || downloadJob.failedIds.length > 0
  ));

  const prepPercent = prepProgress ? Math.round(prepProgress.percent) : null;
  const prepLabel = (() => {
    if (switching) return '换集中…';
    if (!prepProgress) return '正在准备这一集…';
    const pct = prepPercent != null && prepPercent > 0 ? ` ${prepPercent}%` : '';
    switch (prepProgress.stage) {
      case 'done':
        return '马上开始…';
      case 'transcoding':
        return `正在转码这一集${pct}`;
      case 'downloading':
        return `正在下载这一集${pct}`;
      case 'error':
        return '准备失败，稍后重试';
      default:
        return '正在准备这一集…';
    }
  })();
  const prepValue = !switching
    && prepProgress
    && prepProgress.stage !== 'idle'
    && prepProgress.stage !== 'queued'
    && prepProgress.stage !== 'error'
    && prepPercent != null
    && prepPercent > 0
    ? prepPercent / 100
    : undefined;

  return (
    <div className="drama-page">
      <header className="drama-head">
        <div className="drama-head-left">
          <button type="button" className="detail-back drama-back" onClick={goBack} aria-label="返回">
            <ArrowLeftOutlined />
            <span>返回</span>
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
                title="评论：集评与剧评"
                aria-pressed={commentOpen}
                onClick={() => setCommentOpen((v) => !v)}
              >
                <MessageOutlined />
                <span>评</span>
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

      {loading ? (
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
      ) : !data ? (
        <div className="empty-state">
          <p>{error || '这部剧暂时打不开'}</p>
          <button className="btn-primary" style={{ marginTop: 12 }} onClick={() => setRetryKey((v) => v + 1)}>
            重试
          </button>
        </div>
      ) : (
        <div className="drama-body">
          <div className="drama-main">
            <div
              ref={playerRef}
              className={`drama-player${portrait ? ' portrait' : ''}${fullscreen ? ' fullscreen' : ''}`}
              onTouchStart={onPlayerTouchStart}
              onTouchEnd={onPlayerTouchEnd}
              onClick={onPlayerClick}
              onDoubleClick={onPlayerDoubleClick}
            >
              <video
                ref={videoRef}
                src={videoSrc}
                controls={false}
                autoPlay
                playsInline
                onLoadedMetadata={() => {
                  setPreparing(false);
                  onLoadedMetadata();
                }}
                onCanPlay={() => {
                  setPreparing(false);
                  schedulePrewarm();
                  resumePip();
                }}
                onPlay={() => {
                  const audiobook = useAudio.getState();
                  if (audiobook.open && audiobook.playing) audiobook.pause();
                  watchTick.current = performance.now();
                  syncMediaPlaybackState();
                }}
                onTimeUpdate={onTimeUpdate}
                onPause={() => {
                  watchTick.current = 0;
                  syncMediaPlaybackState();
                  // 换源/切换集时 load() 也会触发 pause，别把旧集的时间写到新集上
                  if (switching || preparing) return;
                  const v = videoRef.current;
                  if (v) persistWatch(v.currentTime, true);
                }}
                onEnded={onEnded}
                onError={() => {
                  setPreparing(false);
                  if (!useBackup && data.backupUrl) {
                    setUseBackup(true);
                    return;
                  }
                  // 高码率转码失败/断网时退回这一集自带的默认档，别直接报黑屏。
                  if (
                    effectiveQuality && fallbackQuality &&
                    effectiveQuality.toLowerCase() !== fallbackQuality.toLowerCase() &&
                    qualityFallbackRef.current !== data.videoId
                  ) {
                    qualityFallbackRef.current = data.videoId;
                    pendingSeekRef.current = videoRef.current?.currentTime ?? null;
                    // 只在这次播放降档，不覆盖用户的清晰度偏好
                    setQuality(fallbackQuality);
                    return;
                  }
                  setVideoError('这一集放不出来，可能是转码失败，过会儿再试');
                }}
              />
              <DramaControls
                videoRef={videoRef}
                data={data}
                portrait={portrait}
                fullscreen={fullscreen}
                resolutions={resolutions}
                quality={quality}
                effectiveQuality={effectiveQuality || data.defaultResolution || '当前片源'}
                onQualityChange={changeQuality}
                qualityLoading={qualityLoading}
                qualityError={qualityError}
                onRefreshResolutions={() => setQualityRetryKey((value) => value + 1)}
                onFullscreenChange={(on) => { void setPlayerFullscreen(on); }}
                onTogglePortrait={() => setPortrait((value) => {
                  const next = !value;
                  writePortrait(seriesKey, next);
                  return next;
                })}
                onSwitch={(videoId) => playEpisode(videoId)}
              />
              {(switching || preparing) && (
                <div className="drama-player-mask">
                  <div className="drama-prep" role="status" aria-live="polite" style={themeVars}>
                    <InlineLoading inline text={prepLabel} className="drama-prep-loading" />
                    {prepValue !== undefined && (
                      <ProgressBar className="drama-prep-bar" value={prepValue} tone="sweep" />
                    )}
                  </div>
                </div>
              )}
            </div>

            {downloadNotice && <p className="drama-download-notice">{downloadNotice}</p>}
            {downloadError && <p className="drama-warn">{downloadError}</p>}
            {(error || videoError) && <p className="drama-warn">{videoError || error}</p>}

            {data.intro && (
              <div className="drama-info">
                <h2>简介</h2>
                <p className="drama-intro">{data.intro}</p>
              </div>
            )}
          </div>

          <aside className="drama-eps">
            <div className="drama-eps-head">
              <h2>选集</h2>
              <span>共 {data.episodeCount || data.episodes.length} 集</span>
            </div>
            {showDownloadPanel && (
              <div className="drama-download-tools">
                <div className="drama-download-status">
                  {downloadJob ? (
                    <span>
                      {downloadStageText}
                      {' · '}
                      <b>{downloadJob.done + downloadJob.skipped}/{downloadJob.total}</b> 集
                      {downloadJob.skipped ? ` · 跳过 ${downloadJob.skipped}` : ''}
                    </span>
                  ) : (
                    <span>已选 <b>{selectedDownloadEpisodes.length}</b> 集</span>
                  )}
                  {downloadProgress && (
                    <span>
                      {downloadJob?.failed ? `失败 ${downloadJob.failed} 集` : `${downloadOverall}%`}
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
                    {downloadJob?.quality ? ` · ${downloadJob.quality}` : ''}
                  </div>
                )}
                {downloadJob && !downloading && downloadJob.state !== 'done' && downloadJob.message && (
                  <div className="drama-download-note">{downloadJob.message}</div>
                )}
                <div className="drama-download-actions">
                  {downloading ? (
                    <>
                      <button type="button" className="danger" onClick={stopDownloads}>停止后续</button>
                      <button type="button" onClick={() => nav('/downloads')}>下载页</button>
                    </>
                  ) : (
                    <>
                      {downloadJob && (downloadJob.state !== 'done' || downloadJob.failed > 0 || downloadJob.failedIds.length > 0) && (
                        <button
                          type="button"
                          className="primary"
                          onClick={() => resumeDownloadTask(seriesKey)}
                        >
                          {downloadJob.failed > 0 || downloadJob.failedIds.length > 0
                            ? '重试失败'
                            : downloadJob.state === 'paused'
                              ? '继续下载'
                              : '恢复下载'}
                        </button>
                      )}
                      {downloadJob && (
                        <button type="button" onClick={() => nav('/downloads')}>下载页</button>
                      )}
                      {downloadJob && (
                        <button type="button" onClick={() => removeDownloadTask(seriesKey)}>移除任务</button>
                      )}
                      {downloadMode && (
                        <>
                          <button
                            type="button"
                            onClick={() => setDownloadSelected(new Set(
                              data.episodes
                                .filter((episode) => !episode.needUnlock && !downloaded.has(episode.videoId))
                                .map((episode) => episode.videoId),
                            ))}
                          >
                            全选
                          </button>
                          <button type="button" onClick={() => setDownloadSelected(new Set())}>清空</button>
                          <button
                            type="button"
                            className="primary"
                            disabled={selectedDownloadEpisodes.length === 0}
                            onClick={() => void startDownloads()}
                          >
                            {downloadJob ? '下载所选' : '开始下载'}
                          </button>
                          <button type="button" onClick={exitDownloadMode}>
                            {downloadJob ? '收起' : '取消'}
                          </button>
                        </>
                      )}
                    </>
                  )}
                </div>
                {!downloading && (
                  <label className="drama-download-quality">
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
            <div className="drama-ep-grid">
              {data.episodes.map((e) => (
                <button
                  key={e.videoId}
                  ref={e.index === data.index ? activeEpRef : undefined}
                  className={
                    'drama-ep'
                    + (e.index === data.index ? ' active' : '')
                    + (e.needUnlock ? ' locked' : '')
                    + (downloadMode && downloadSelected.has(e.videoId) ? ' selected' : '')
                    + (downloaded.has(e.videoId) ? ' downloaded' : '')
                  }
                  disabled={e.needUnlock}
                  title={
                    e.needUnlock
                      ? '这一集要解锁才能看'
                      : downloaded.has(e.videoId)
                        ? '已下载到应用数据目录'
                      : downloadMode && !downloading
                        ? (downloadSelected.has(e.videoId) ? '取消选择这一集' : '选择这一集下载')
                        : e.title
                  }
                  aria-label={`第 ${e.index} 集${downloaded.has(e.videoId) ? '，已下载' : ''}`}
                  aria-pressed={downloadMode ? downloadSelected.has(e.videoId) : undefined}
                  onClick={() => {
                    // 下载进行中仍然允许点集数直接切播，别被下载选择模式挡住。
                    if (downloadMode && !downloading) toggleDownloadEpisode(e.videoId);
                    else playEpisode(e.videoId);
                  }}
                >
                  {e.index}
                  {downloaded.has(e.videoId) && <span className="drama-ep-cache" aria-hidden />}
                </button>
              ))}
            </div>
          </aside>
        </div>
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
            {switchLayout.series.length > 0 && (
              <section className="drama-switch-section">
                <div className="drama-switch-section-title">系列剧</div>
                {switchLayout.series.map((group) => (
                  <section className="drama-switch-series" key={group.base}>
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
                        const season = dramaSeasonLabel(it.title);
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
    </div>
  );
}
