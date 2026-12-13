import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import * as api from '@/services/api';
import InlineLoading from '@/components/InlineLoading';
import type { DramaPlay } from '@/types';
import { humanizeError } from '@/utils/toast';

const WIDE = 860;

// 看到哪儿存在本地：关掉页面再打开、刷新都接着上次那一集那一秒继续
const PROGRESS_KEY = 'fanqie.drama.';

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
  const savedRef = useRef<Progress | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastSave = useRef(0);

  // 打开页面：先挑上次看的那一集，没有就让后端挑第一集能看的
  useEffect(() => {
    let cancelled = false;
    const saved = readProgress(seriesId);
    savedRef.current = saved;
    setLoading(true);
    setError('');
    setData(null);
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
  }, [seriesId]);

  // 换集：重新要一次播放地址（每次地址都不同，过期也不怕）
  const playEpisode = useCallback(
    (videoId: string) => {
      setSwitching(true);
      setError('');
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

  // 播完自动下一集（付费集不自动跳，让用户自己点）
  const onEnded = () => {
    if (nextEpisode && !nextEpisode.needUnlock) playEpisode(nextEpisode.videoId);
  };

  const sub = data
    ? [data.rightText || (data.episodeCount ? '共 ' + data.episodeCount + ' 集' : ''), data.status, '第 ' + data.index + ' 集']
      .filter(Boolean)
      .join(' · ')
    : '';
  const narrow = typeof window !== 'undefined' && window.innerWidth < WIDE;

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
        <div className="drama-head-right" />
      </header>

      {loading ? (
        <div className="loading">
          <InlineLoading text="正在拿播放地址…" />
        </div>
      ) : !data ? (
        <div className="empty-state">
          <p>{error || '这部剧暂时打不开'}</p>
        </div>
      ) : (
        <>
          <div className="drama-player">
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
              onSwitch={(videoId) => playEpisode(videoId)}
            />
            {(switching || preparing) && (
              <div className="drama-player-mask">
                <InlineLoading text={switching ? '换集中…' : '正在准备这一集（首次播放要转码，约十几秒）'} />
              </div>
            )}
          </div>

          {(error || videoError) && <p className="drama-warn">{videoError || error}</p>}

          {data.intro && (
            <div className="drama-info">
              <p className="drama-intro">{data.intro}</p>
            </div>
          )}

          <div className="drama-eps">
            <div className="drama-eps-head">
              <h2>选集</h2>
              <span>共 {data.episodeCount || data.episodes.length} 集</span>
            </div>
            <div className="drama-ep-grid">
              {data.episodes.map((e) => (
                <button
                  key={e.videoId}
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
          </div>
        </>
      )}
    </div>
  );
}
