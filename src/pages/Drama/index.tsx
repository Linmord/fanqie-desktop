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
import { Drawer } from 'antd';
import * as api from '@/services/api';
import InlineLoading from '@/components/InlineLoading';
import DramaControls from '@/components/DramaControls';
import CommentDrawer from '@/components/CommentDrawer';
import { useBookshelf } from '@/stores/bookshelf';
import { isDramaJobActive, useDramaDownloads } from '@/stores/dramaDownloads';
import { useSidebarTabs } from '@/stores/tabs';
import { useAccount } from '@/stores/account';
import { useAudio } from '@/stores/audio';
import { addDramaWatchSeconds, rememberDramaWatch } from '@/services/dramaLocal';
import { patchAppState, readAppState } from '@/services/appState';
import { parseDramaTimePoint } from '@/services/dramaParse';
import type { Book, Chapter, DramaPlay, DramaTimePointEntry, DramaTimePointMap } from '@/types';
import { humanizeError, toastError, toastOk } from '@/utils/toast';

// 看到哪儿存在本地：关掉页面再打开、刷新都接着上次那一集那一秒继续
const PROGRESS_KEY = 'fanqie.drama.';
const PROGRESS_STATE_KEY = 'dramaProgress';
const PORTRAIT_KEY = '{{SECRET_wchprssm}}';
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

function readProgress(seriesId: string): Progress | null {
  const saved = readAppState()[PROGRESS_STATE_KEY];
  if (saved && typeof saved === 'object') {
    const raw = (saved as Record<string, unknown>)[seriesId] as Progress | undefined;
    if (raw?.videoId) {
      return {
        videoId: String(raw.videoId),
        index: Math.max(1, Number(raw.index) || 1),
        time: Math.max(0, Number(raw.time) || 0),
      };
    }
  }
  try {
    const raw = JSON.parse(localStorage.getItem(PROGRESS_KEY + seriesId) || 'null');
    if (!raw || !raw.videoId) return null;
    return {
      videoId: String(raw.videoId),
      index: Number(raw.index) || 1,
      time: Number(raw.time) || 0,
    };
  } catch {
    return null;
  }
}

function writeProgress(seriesId: string, p: Progress) {
  const saved = readAppState()[PROGRESS_STATE_KEY];
  const map = saved && typeof saved === 'object'
    ? { ...(saved as Record<string, Progress>) }
    : {};
  map[seriesId] = p;
  void patchAppState({ [PROGRESS_STATE_KEY]: map });
  try {
    localStorage.setItem(PROGRESS_KEY + seriesId, JSON.stringify(p));
  } catch {
    /* 存不下就算了，只是下次不能续播 */
  }
}

function readPortrait(seriesId: string): boolean | null {
  try {
    const raw = localStorage.getItem(PORTRAIT_KEY + seriesId);
    return raw === '1' ? true : raw === '0' ? false : null;
  } catch {
    return null;
  }
}

function writePortrait(seriesId: string, portrait: boolean) {
  try {
    localStorage.setItem(PORTRAIT_KEY + seriesId, portrait ? '1' : '0');
  } catch {
    /* 偏好存不下不影响当前播放 */
  }
}

export default function Drama() {
  const { seriesId = '' } = useParams();
  const nav = useNavigate();
  const [data, setData] = useState<DramaPlay | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [switching, setSwitching] = useState(false);
  // 后端要先把片源解密转成 H.264，首次点开要等十几秒，这期间给个明确提示
  const [preparing, setPreparing] = useState(false);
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
  // 同一原著下的其他改编剧：timepoint 的 video_cover_map 给出 series_id 与封面。
  // 这里没有剧名接口，label 用「本剧 / 主改编 / 改编 N」区分，title 里带完整 series_id。
  const switchOptions = (() => {
    const cover = novelMap?.videoCover ?? {};
    const ids = Object.keys(cover);
    return ids.map((id, i) => ({
      seriesId: id,
      cover: cover[id],
      label: id === seriesId ? '本剧' : id === novelMap?.matchVideoId ? '主改编' : `改编 ${i + 1}`,
    }));
  })();
  const switchCount = switchOptions.length;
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
  const seriesKey = data?.seriesId || seriesId;
  const user = useAccount((s) => s.user);
  const loggedIn = !!user;
  const viewerKey = user?.id || 'guest';
  const addToShelf = useBookshelf((s) => s.add);
  const removeFromShelf = useBookshelf((s) => s.remove);
  const isFav = useBookshelf((s) => !!seriesKey && s.items.some((i) => i.book.id === seriesKey));
  const openSidebarTab = useSidebarTabs((s) => s.openTab);
  const downloadJob = useDramaDownloads((s) => s.jobs[seriesKey]);
  const startDownloadTask = useDramaDownloads((s) => s.start);
  const stopDownloadTask = useDramaDownloads((s) => s.stop);
  const downloading = isDramaJobActive(downloadJob);
  const downloadProgress = downloadJob
    ? {
      done: downloadJob.done,
      failed: downloadJob.failed,
      skipped: downloadJob.skipped,
      total: downloadJob.total,
      index: downloadJob.index,
      percent: downloadJob.percent,
    }
    : null;
  const downloadError = downloadJob?.state === 'error' ? downloadJob.error : '';
  const downloadNotice = downloadJob?.state === 'done' ? downloadJob.message : '';

  const refreshDownloaded = useCallback(async (videoIds: string[]) => {
    if (!videoIds.length) {
      setDownloaded(new Set());
      return new Set<string>();
    }
    const result = await api.dramaCached(videoIds);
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
    const saved = readProgress(seriesId);
    savedRef.current = saved;
    setLoading(true);
    setError('');
    setData(null);
    setPortrait(readPortrait(seriesId) === true);
    setDownloadMode(false);
    setDownloadSelected(new Set());
    setDownloaded(new Set());
    setCommentOpen(false);
    setNovelMap(null);
    setNovelChapters([]);
    api
      .dramaPlay(seriesId, saved?.videoId)
      .then((res) => {
        if (cancelled) return;
        setData(res);
        void refreshDownloaded(res.episodes.map((episode) => episode.videoId)).catch(() => undefined);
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
      void refreshDownloaded(data.episodes.map((episode) => episode.videoId)).catch(() => undefined);
    }
  }, [data?.seriesId, downloadJob?.state, refreshDownloaded]);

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
          const checked = await api.dramaCached([videoId]).catch(() => ({ items: [] }));
          const episode = data?.episodes.find((item) => item.videoId === videoId);
          const cached = checked.items.some((item) => item.videoId === videoId && item.cached);
          if (episode && cached && data) {
            savedRef.current = null;
            setUseBackup(false);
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
          const res = await api.dramaPlay(seriesId, videoId);
          savedRef.current = null; // 换集不续播，从头放
          setUseBackup(false);
          setData(res);
        } catch (e) {
          setError(humanizeError(e as Error, '换集失败'));
        } finally {
          setSwitching(false);
        }
      })();
    },
    [data, persistWatch, seriesId],
  );

  // 元数据就绪后才能 seek，太靠前或快到结尾就不折腾了
  const onLoadedMetadata = () => {
    const v = videoRef.current;
    const saved = savedRef.current;
    if (!v || !data) return;
    if (saved && saved.videoId === data.videoId) {
      const total = v.duration || 0;
      if (saved.time > 3 && total > 0 && saved.time < total - 3) v.currentTime = saved.time;
    }
    // 新打开或刚切集时，元数据就绪即记入历史与书架，不等第一次 timeupdate。
    persistWatch(v.currentTime, true);
  };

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

  // <video> 不再按 videoId 重建（那样画中画必被关掉），只换 src。
  // 但换 src 不会自动重播，这里显式 load + play，保持「换集就接着放」。
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !currentVideoId) return;
    try {
      v.load();
      void v.play().catch(() => undefined);
    } catch {
      /* 自动播放被拦时用户点一下播放键即可 */
    }
  }, [currentVideoId, useBackup]);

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
    if (!future) return;
    prewarmKeyRef.current = data.videoId;
    const generation = prewarmGenerationRef.current;
    window.clearTimeout(prewarmTimerRef.current);
    prewarmTimerRef.current = window.setTimeout(() => {
      if (generation !== prewarmGenerationRef.current) return;
      api.dramaPlay(seriesId, future.videoId).catch(() => undefined);
    }, 1200);
  }, [data, seriesId]);

  const switchEpisodeByStep = useCallback(
    (dir: number) => {
      if (!data || switching) return false;
      const at = data.episodes.findIndex((e) => e.videoId === data.videoId);
      if (at < 0) return false;
      const target = data.episodes[at + dir];
      if (!target || target.needUnlock) return false;
      playEpisode(target.videoId);
      return true;
    },
    [data, playEpisode, switching],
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

  const startDownloads = async () => {
    if (!data || downloading || selectedDownloadEpisodes.length === 0) return;
    const episodes = selectedDownloadEpisodes;
    await startDownloadTask({
      seriesId: seriesKey,
      title: data.title,
      cover: data.cover,
      episodeCount: data.episodeCount || data.episodes.length,
      episodes: episodes.map((episode) => ({
        videoId: episode.videoId,
        index: episode.index,
        title: episode.title,
      })),
    });
    await refreshDownloaded(data.episodes.map((episode) => episode.videoId)).catch(() => undefined);
  };

  // 播完自动下一集（付费集不自动跳，让用户自己点）
  const onEnded = () => {
    watchTick.current = 0;
    syncMediaPlaybackState();
    if (nextEpisode && !nextEpisode.needUnlock) {
      playEpisode(nextEpisode.videoId);
      return;
    }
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

  const downloadOverall = downloadProgress
    ? Math.min(100, Math.round(
      ((downloadProgress.done + downloadProgress.failed + downloadProgress.skipped)
        + (downloading && downloadProgress.percent > 0 && downloadProgress.percent < 100
          ? downloadProgress.percent / 100
          : 0))
      / Math.max(1, downloadProgress.total) * 100,
    ))
    : 0;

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
                title={downloadMode ? '退出下载选择' : '选择剧集下载'}
                disabled={downloading}
                onClick={() => {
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
        <div className="loading">
          <InlineLoading text="正在拿播放地址…" />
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
                src={useBackup && data.backupUrl ? data.backupUrl : data.playUrl}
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
                  setVideoError('这一集放不出来，可能是转码失败，过会儿再试');
                }}
              />
              <DramaControls
                videoRef={videoRef}
                data={data}
                portrait={portrait}
                fullscreen={fullscreen}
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
                  <InlineLoading text={switching ? '换集中…' : '正在准备这一集（首次播放要转码，约十几秒）'} />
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
            {downloadMode && (
              <div className="drama-download-tools">
                <div className="drama-download-status">
                  <span>已选 <b>{selectedDownloadEpisodes.length}</b> 集</span>
                  {downloadProgress && (
                    <span>
                      {downloadProgress.done + downloadProgress.failed + downloadProgress.skipped}/{downloadProgress.total}
                      {downloadProgress.skipped ? ` · 跳过 ${downloadProgress.skipped}` : ''}
                      {downloading ? ` · 第 ${downloadProgress.index} 集 ${downloadProgress.percent}%` : ''}
                    </span>
                  )}
                </div>
                {downloadProgress && (
                  <div className="drama-download-meter" aria-label={`下载进度 ${downloadOverall}%`}>
                    <i style={{ width: `${downloadOverall}%` }} />
                  </div>
                )}
                <div className="drama-download-actions">
                  {downloading ? (
                    <button type="button" className="danger" onClick={stopDownloads}>停止后续</button>
                  ) : (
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
                        开始下载
                      </button>
                      <button type="button" onClick={exitDownloadMode}>取消</button>
                    </>
                  )}
                </div>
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

      {/* 集评挂当前 vid，剧评挂 seriesId；集评/剧评由面板内 tab 切 */}
        <Drawer
        open={switchOpen}
        placement="bottom"
        height="auto"
        closable={false}
        onClose={() => setSwitchOpen(false)}
        styles={{ body: { padding: '8px 0 16px' }, content: { borderRadius: '12px 12px 0 0' } }}
      >
        <div className="drama-switch-head">
          <span>改编剧</span>
          <span className="drama-switch-count">{switchCount} 部</span>
        </div>
        <div className="drama-switch-row">
          {switchOptions.map((it) => (
            <button
              key={it.seriesId}
              type="button"
              className={`drama-switch-card${it.seriesId === seriesId ? ' current' : ''}`}
              title={`${it.label} · ${it.seriesId}`}
              onClick={() => {
                setSwitchOpen(false);
                if (it.seriesId !== seriesId) nav(`/drama/${it.seriesId}`);
              }}
            >
              {it.cover ? (
                <img src={it.cover} alt="" referrerPolicy="no-referrer" />
              ) : (
                <span className="drama-switch-cover-empty" />
              )}
              <span className="drama-switch-label">{it.label}</span>
              {it.seriesId === seriesId && <i className="drama-switch-dot" />}
            </button>
          ))}
        </div>
      </Drawer>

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
    </div>
  );
}
