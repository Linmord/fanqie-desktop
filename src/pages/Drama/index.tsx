import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeftOutlined,
  DownloadOutlined,
  LoadingOutlined,
  StarFilled,
  StarOutlined,
} from '@ant-design/icons';
import * as api from '@/services/api';
import InlineLoading from '@/components/InlineLoading';
import DramaControls from '@/components/DramaControls';
import { useBookshelf } from '@/stores/bookshelf';
import { rememberDramaWatch } from '@/services/dramaLocal';
import type { Book, DramaPlay } from '@/types';
import { humanizeError, toastError, toastOk } from '@/utils/toast';

// 看到哪儿存在本地：关掉页面再打开、刷新都接着上次那一集那一秒继续
const PROGRESS_KEY = 'fanqie.drama.';
const PORTRAIT_KEY = '{{SECRET_wchprssm}}';
const GESTURE_LOCK_MS = 550;
const SWIPE_MIN_PX = 42;

type Progress = { videoId: string; index: number; time: number };
type DownloadProgress = {
  done: number;
  failed: number;
  total: number;
  index: number;
  percent: number;
};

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

function safeFileName(text: string) {
  return text.replace(/[\\/:*?"<>|\r\n]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || '短剧';
}

function videoExt(url: URL, contentType: string) {
  const fromPath = url.pathname.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase();
  if (fromPath && ['mp4', 'm4v', 'webm', 'mov', 'mkv'].includes(fromPath)) return fromPath;
  if (contentType.includes('webm')) return 'webm';
  if (contentType.includes('quicktime')) return 'mov';
  if (contentType.includes('matroska')) return 'mkv';
  return 'mp4';
}

async function readVideoBlob(
  response: Response,
  signal: AbortSignal,
  onProgress: (percent: number) => void,
) {
  const total = Number(response.headers.get('content-length') || 0);
  if (!response.body) return response.blob();
  const reader = response.body.getReader();
  const chunks: BlobPart[] = [];
  let loaded = 0;
  let lastPercent = -1;
  try {
    while (true) {
      if (signal.aborted) throw new DOMException('下载已停止', 'AbortError');
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      chunks.push(value as BlobPart);
      loaded += value.byteLength;
      if (total > 0) {
        const percent = Math.min(100, Math.round((loaded / total) * 100));
        if (percent !== lastPercent) {
          lastPercent = percent;
          onProgress(percent);
        }
      }
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
  return new Blob(chunks, { type: response.headers.get('content-type') || 'video/mp4' });
}

function saveVideoBlob(blob: Blob, filename: string) {
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 2000);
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
  const [downloading, setDownloading] = useState(false);
  const [downloadMode, setDownloadMode] = useState(false);
  const [downloadSelected, setDownloadSelected] = useState<Set<string>>(() => new Set());
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgress | null>(null);
  const [downloadError, setDownloadError] = useState('');
  const [retryKey, setRetryKey] = useState(0);
  const savedRef = useRef<Progress | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const playerRef = useRef<HTMLDivElement | null>(null);
  const activeEpRef = useRef<HTMLButtonElement | null>(null);
  const lastSave = useRef(0);
  const gestureLock = useRef(0);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const downloadAbortRef = useRef<AbortController | null>(null);
  const downloadRunRef = useRef(0);
  const prewarmTimerRef = useRef<number | undefined>(undefined);
  const prewarmGenerationRef = useRef(0);
  const prewarmKeyRef = useRef('');
  const seriesKey = data?.seriesId || seriesId;
  const addToShelf = useBookshelf((s) => s.add);
  const removeFromShelf = useBookshelf((s) => s.remove);
  const isFav = useBookshelf((s) => !!seriesKey && s.items.some((i) => i.book.id === seriesKey));

  useEffect(() => {
    if (useBookshelf.getState().items.length) return;
    useBookshelf.getState().load().catch(() => undefined);
  }, []);

  useEffect(() => () => {
    downloadAbortRef.current?.abort();
    downloadRunRef.current += 1;
    window.clearTimeout(prewarmTimerRef.current);
    prewarmGenerationRef.current += 1;
  }, []);

  // 打开页面：先挑上次看的那一集，没有就让后端挑第一集能看的
  useEffect(() => {
    let cancelled = false;
    downloadAbortRef.current?.abort();
    downloadAbortRef.current = null;
    downloadRunRef.current += 1;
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
    setDownloadProgress(null);
    setDownloading(false);
    setDownloadError('');
    api
      .dramaPlay(seriesId, saved?.videoId)
      .then((res) => {
        if (cancelled) return;
        setData(res);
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
  }, [seriesId, retryKey]);

  // 选集面板自己滚，切集后把当前集滚回可见区域
  useEffect(() => {
    activeEpRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [data?.index]);

  // 换集：重新要一次播放地址（每次地址都不同，过期也不怕）
  const playEpisode = useCallback(
    (videoId: string) => {
      setSwitching(true);
      setError('');
      setDownloadError('');
      api
        .dramaPlay(seriesId, videoId)
        .then((res) => {
          savedRef.current = null; // 换集不续播，从头放
          setUseBackup(false);
          setData(res);
        })
        .catch((e: Error) => setError(humanizeError(e, '换集失败')))
        .finally(() => setSwitching(false));
    },
    [seriesId],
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
    setDownloadProgress(null);
    setDownloadError('');
    setDownloadSelected(new Set(
      data.episodes
        .filter((episode) => episode.index >= data.index && !episode.needUnlock)
        .map((episode) => episode.videoId),
    ));
  };

  const exitDownloadMode = () => {
    if (downloading) return;
    setDownloadMode(false);
    setDownloadSelected(new Set());
    setDownloadProgress(null);
    setDownloadError('');
  };

  const toggleDownloadEpisode = (videoId: string) => {
    if (downloading) return;
    setDownloadSelected((current) => {
      const next = new Set(current);
      if (next.has(videoId)) next.delete(videoId);
      else next.add(videoId);
      return next;
    });
  };

  const stopDownloads = () => {
    downloadAbortRef.current?.abort();
  };

  const startDownloads = async () => {
    if (!data || downloading || selectedDownloadEpisodes.length === 0) return;
    const currentData = data;
    const episodes = selectedDownloadEpisodes;
    const runId = ++downloadRunRef.current;
    const controller = new AbortController();
    downloadAbortRef.current = controller;
    setDownloading(true);
    setDownloadError('');
    setDownloadProgress({
      done: 0,
      failed: 0,
      total: episodes.length,
      index: episodes[0].index,
      percent: 0,
    });
    let done = 0;
    let failed = 0;
    const failures: string[] = [];
    try {
      for (const episode of episodes) {
        if (controller.signal.aborted || runId !== downloadRunRef.current) break;
        setDownloadProgress({ done, failed, total: episodes.length, index: episode.index, percent: 0 });
        try {
          const play = episode.videoId === currentData.videoId
            ? currentData
            : await api.dramaPlay(seriesId, episode.videoId);
          if (controller.signal.aborted) break;
          const url = new URL(play.playUrl, window.location.href);
          const response = await fetch(url.href, { signal: controller.signal });
          if (!response.ok) throw new Error(`片源返回 HTTP ${response.status}`);
          const contentType = (response.headers.get('content-type') || '').toLowerCase();
          if (contentType.includes('text/html') || contentType.includes('application/json')) {
            throw new Error('片源地址返回的不是视频文件');
          }
          const blob = await readVideoBlob(response, controller.signal, (percent) => {
            if (runId === downloadRunRef.current) {
              setDownloadProgress({ done, failed, total: episodes.length, index: episode.index, percent });
            }
          });
          if (!blob.size) throw new Error('片源文件为空');
          if (controller.signal.aborted) break;
          const ext = videoExt(url, contentType);
          saveVideoBlob(blob, `${safeFileName(currentData.title)}_第${episode.index}集.${ext}`);
          done += 1;
        } catch (error) {
          if (controller.signal.aborted || runId !== downloadRunRef.current) break;
          failed += 1;
          const reason = error instanceof Error ? error.message : '未知错误';
          failures.push(`第 ${episode.index} 集：${reason}`);
        }
        if (runId === downloadRunRef.current) {
          setDownloadProgress({ done, failed, total: episodes.length, index: episode.index, percent: 100 });
        }
        if (controller.signal.aborted) break;
        await new Promise((resolve) => window.setTimeout(resolve, 180));
      }
      if (runId !== downloadRunRef.current) return;
      if (controller.signal.aborted) {
        toastOk(`已停止下载，本次完成 ${done} 集`);
      } else if (failed > 0) {
        const summary = `下载结束：成功 ${done} 集，失败 ${failed} 集。${failures.slice(0, 2).join('；')}`;
        setDownloadError(summary);
        toastError(summary);
      } else {
        toastOk(`已下载 ${done} 集`);
      }
    } finally {
      if (runId === downloadRunRef.current) {
        setDownloading(false);
        if (downloadAbortRef.current === controller) downloadAbortRef.current = null;
      }
    }
  };

  // 播完自动下一集（付费集不自动跳，让用户自己点）
  const onEnded = () => {
    if (nextEpisode && !nextEpisode.needUnlock) playEpisode(nextEpisode.videoId);
  };

  const goBack = () => {
    if (Number(window.history.state?.idx || 0) > 0) nav(-1);
    else nav('/', { replace: true });
  };

  const sub = data
    ? [data.rightText || (data.episodeCount ? '共 ' + data.episodeCount + ' 集' : ''), data.status, '第 ' + data.index + ' 集']
      .filter(Boolean)
      .join(' · ')
    : '';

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
          {data && (
            <>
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
          )}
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
                      {downloadProgress.done + downloadProgress.failed}/{downloadProgress.total}
                      {downloading ? ` · 第 ${downloadProgress.index} 集 ${downloadProgress.percent}%` : ''}
                    </span>
                  )}
                </div>
                <div className="drama-download-actions">
                  {downloading ? (
                    <button type="button" className="danger" onClick={stopDownloads}>停止</button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => setDownloadSelected(new Set(
                          data.episodes.filter((episode) => !episode.needUnlock).map((episode) => episode.videoId),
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
                  }
                  disabled={e.needUnlock}
                  title={
                    e.needUnlock
                      ? '这一集要解锁才能看'
                      : downloadMode
                        ? (downloadSelected.has(e.videoId) ? '取消选择这一集' : '选择这一集下载')
                        : e.title
                  }
                  aria-pressed={downloadMode ? downloadSelected.has(e.videoId) : undefined}
                  onClick={() => {
                    if (downloadMode) toggleDownloadEpisode(e.videoId);
                    else playEpisode(e.videoId);
                  }}
                >
                  {e.index}
                </button>
              ))}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
