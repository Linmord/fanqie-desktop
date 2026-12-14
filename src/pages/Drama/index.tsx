import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { DownloadOutlined, LoadingOutlined, StarFilled, StarOutlined } from '@ant-design/icons';
import * as api from '@/services/api';
import InlineLoading from '@/components/InlineLoading';
import DramaControls from '@/components/DramaControls';
import { useBookshelf } from '@/stores/bookshelf';
import type { Book, DramaPlay } from '@/types';
import { humanizeError, toastError, toastOk } from '@/utils/toast';

// 看到哪儿存在本地：关掉页面再打开、刷新都接着上次那一集那一秒继续
const PROGRESS_KEY = 'fanqie.drama.';
const GESTURE_LOCK_MS = 550;
const SWIPE_MIN_PX = 42;

type Progress = { videoId: string; index: number; time: number };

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
  const [downloadError, setDownloadError] = useState('');
  const [retryKey, setRetryKey] = useState(0);
  const savedRef = useRef<Progress | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const playerRef = useRef<HTMLDivElement | null>(null);
  const activeEpRef = useRef<HTMLButtonElement | null>(null);
  const lastSave = useRef(0);
  const gestureLock = useRef(0);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const seriesKey = data?.seriesId || seriesId;
  const addToShelf = useBookshelf((s) => s.add);
  const removeFromShelf = useBookshelf((s) => s.remove);
  const isFav = useBookshelf((s) => !!seriesKey && s.items.some((i) => i.book.id === seriesKey));

  useEffect(() => {
    if (useBookshelf.getState().items.length) return;
    useBookshelf.getState().load().catch(() => undefined);
  }, []);

  // 打开页面：先挑上次看的那一集，没有就让后端挑第一集能看的
  useEffect(() => {
    let cancelled = false;
    const saved = readProgress(seriesId);
    savedRef.current = saved;
    setLoading(true);
    setError('');
    setData(null);
    setPortrait(false);
    setDownloadError('');
    api
      .dramaPlay(seriesId, saved?.videoId)
      .then((res) => {
        if (!cancelled) setData(res);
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
  };

  // 换集或首次进页后进入「准备中」，能播了再收起来
  const currentVideoId = data?.videoId;
  useEffect(() => {
    if (!currentVideoId) return;
    setPreparing(true);
    setVideoError('');
  }, [currentVideoId]);

  const nextEpisode = data ? data.episodes.find((e) => e.index === data.index + 1) : undefined;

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
      toastOk('已收藏，并加入书架');
    } catch (e) {
      toastError(e, '更新短剧收藏失败');
    } finally {
      setFavoriteBusy(false);
    }
  };

  // 网关把每一集转成同源 /drama-stream/<videoId>，fetch 成 blob 后交给浏览器保存。
  const downloadCurrent = async () => {
    if (!data || downloading) return;
    setDownloadError('');
    setDownloading(true);
    let objectUrl = '';
    try {
      const url = new URL(data.playUrl, window.location.href);
      const response = await fetch(url.href);
      if (!response.ok) throw new Error(`下载失败：片源返回 HTTP ${response.status}`);
      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html') || contentType.includes('application/json')) {
        throw new Error('下载失败：片源地址返回的不是视频文件');
      }
      const blob = await response.blob();
      if (!blob.size) throw new Error('下载失败：片源文件为空');
      const ext = videoExt(url, contentType);
      const link = document.createElement('a');
      objectUrl = URL.createObjectURL(blob);
      link.href = objectUrl;
      link.download = `${safeFileName(data.title)}_第${data.index}集.${ext}`;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      link.remove();
      toastOk(`已开始下载第 ${data.index} 集`);
    } catch (e) {
      const message = e instanceof TypeError
        ? '下载失败：片源拒绝跨域读取，当前没有同源下载通道'
        : e instanceof Error
          ? e.message
          : '下载失败';
      setDownloadError(message);
      toastError(message);
    } finally {
      setDownloading(false);
      if (objectUrl) window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    }
  };

  // 播完自动下一集（付费集不自动跳，让用户自己点）
  const onEnded = () => {
    if (nextEpisode && !nextEpisode.needUnlock) playEpisode(nextEpisode.videoId);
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
          <button className="drama-back" onClick={() => nav(-1)} aria-label="返回">
            ←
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
                className="drama-head-action"
                title={`下载第 ${data.index} 集`}
                disabled={downloading}
                onClick={() => void downloadCurrent()}
              >
                {downloading ? <LoadingOutlined /> : <DownloadOutlined />}
                <span>{downloading ? '下载中' : '下载'}</span>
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
                onCanPlay={() => setPreparing(false)}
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
                onTogglePortrait={() => setPortrait((value) => !value)}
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
            <div className="drama-ep-grid">
              {data.episodes.map((e) => (
                <button
                  key={e.videoId}
                  ref={e.index === data.index ? activeEpRef : undefined}
                  className={
                    'drama-ep' + (e.index === data.index ? ' active' : '') + (e.needUnlock ? ' locked' : '')
                  }
                  disabled={e.needUnlock}
                  title={e.needUnlock ? '这一集要解锁才能看' : e.title}
                  onClick={() => playEpisode(e.videoId)}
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
