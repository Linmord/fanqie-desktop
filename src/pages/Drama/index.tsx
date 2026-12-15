import { useCallback, useEffect, useRef, useState } from 'react';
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
import { rememberDramaWatch } from '@/services/dramaLocal';
import { parseDramaTimePoint } from '@/services/dramaParse';
import type { Book, Chapter, DramaPlay, DramaTimePointMap } from '@/types';
import { humanizeError, toastError, toastOk } from '@/utils/toast';

// 看到哪儿存在本地：关掉页面再打开、刷新都接着上次那一集那一秒继续
const PROGRESS_KEY = 'fanqie.drama.';
const PORTRAIT_KEY = '{{SECRET_wchprssm}}';
const GESTURE_LOCK_MS = 550;
const SWIPE_MIN_PX = 42;

type Progress = { videoId: string; index: number; time: number };

/** 计数展示：过万折算成「x.x 万」，零值不显示 */
function countText(n: number | undefined, unit: string): string {
  const v = Number(n) || 0;
  if (v <= 0) return '';
  if (v >= 10000) return `${(v / 10000).toFixed(1).replace(/\.0$/, '')} 万${unit}`;
  return `${v} ${unit}`;
}

function readProgress(seriesId: string): Progress | null {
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
  const activeEpRef = useRef<HTMLButtonElement | null>(null);
  const lastSave = useRef(0);
  const gestureLock = useRef(0);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const prewarmTimerRef = useRef<number | undefined>(undefined);
  const prewarmGenerationRef = useRef(0);
  const prewarmKeyRef = useRef('');
  const seriesKey = data?.seriesId || seriesId;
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

  // 换集：重新要一次播放地址（每次地址都不同，过期也不怕）
  const playEpisode = useCallback(
    (videoId: string) => {
      setSwitching(true);
      setError('');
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
    [data, seriesId],
  );

  // 元数据就绪后才能 seek，太靠前或快到结尾就不折腾了
  const onLoadedMetadata = () => {
    const v = videoRef.current;
    const saved = savedRef.current;
    if (!v || !saved || !data || saved.videoId !== data.videoId) return;
    const total = v.duration || 0;
    if (saved.time > 3 && total > 0 && saved.time < total - 3) v.currentTime = saved.time;
  };

  // 进度每 3 秒落一次盘，别给 localStorage 添麻烦
  const onTimeUpdate = () => {
    const v = videoRef.current;
    if (!v || !data) return;
    const now = Date.now();
    if (now - lastSave.current < 3000) return;
    lastSave.current = now;
    writeProgress(seriesId, { videoId: data.videoId, index: data.index, time: v.currentTime });
    rememberDramaWatch({
      seriesId,
      title: data.title,
      cover: data.cover,
      intro: data.intro,
      index: data.index,
      total: data.episodeCount || data.episodes.length,
      videoId: data.videoId,
      time: v.currentTime,
    });
  };

  // 换集或首次进页后进入「准备中」，能播了再收起来
  const currentVideoId = data?.videoId;
  useEffect(() => {
    if (!currentVideoId) return;
    setPreparing(true);
    setVideoError('');
  }, [currentVideoId]);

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
    if (nextEpisode && !nextEpisode.needUnlock) playEpisode(nextEpisode.videoId);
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
      .dramaTimePoint(novelBookId)
      .then((raw) => {
        if (alive) setNovelMap(parseDramaTimePoint(raw));
      })
      .catch(() => {
        if (alive) setNovelMap(null);
      });
    return () => {
      alive = false;
    };
  }, [novelBookId]);
  // 当前这一集落在原著第几章第几段；没命中就是一整集的粗粒度映射
  const novelEntry = data && novelMap ? novelMap.videoToNovel[data.videoId]?.[0] ?? null : null;
  useEffect(() => {
    if (!novelBookId || !novelEntry) return;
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
  }, [novelBookId, novelEntry?.itemId]); // eslint-disable-line react-hooks/exhaustive-deps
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
  const novelLabel = novelEntry && novelChapterNo > 0
    ? `本集原著 · 第 ${novelChapterNo} 章`
    : '本集原著';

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
              className={`drama-player${portrait ? ' portrait' : ''}`}
              onTouchStart={onPlayerTouchStart}
              onTouchEnd={onPlayerTouchEnd}
            >
              <video
                key={data.videoId}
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
                }}
                onTimeUpdate={onTimeUpdate}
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
