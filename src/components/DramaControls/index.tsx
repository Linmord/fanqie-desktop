import { useEffect, useRef, useState } from 'react';\nimport { Popover } from 'antd';
import {
  CaretRightOutlined, FullscreenOutlined, PauseOutlined, SoundOutlined, StepBackwardOutlined,
  StepForwardOutlined, SwapOutlined,
} from '@ant-design/icons';
import type { DramaPlay } from '@/types';

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];
const RATIOS = ['contain', 'cover'] as const;
const RESOLUTIONS = ['自动', '1080p', '720p', '480p'] as const;

interface Props {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  data: DramaPlay;
  onSwitch: (videoId: string) => void;
}

/** 自绘播放器控制条：播放/暂停、进度、倍速、分辨率、音量、全屏、弹幕开关。 */
export default function DramaControls({ videoRef, data, onSwitch }: Props) {
  const v = videoRef.current;
  const [playing, setPlaying] = useState(false);
  const [ended, setEnded] = useState(false);
  const [cur, setCur] = useState(0);
  const [total, setTotal] = useState(0);
  const [rate, setRate] = useState(1);
  const [volume, setVolume] = useState(1);
  const [ratio, setRatio] = useState<(typeof RATIOS)[number]>('contain');
  const [res, setRes] = useState<(typeof RESOLUTIONS)[number]>('自动');
  const [danmakuOn, setDanmakuOn] = useState(true);
  const [showDanmaku, setShowDanmaku] = useState(false);

  // 数据变化时重置进度/倍速
  useEffect(() => {
    setPlaying(false);
    setEnded(false);
    setCur(0);
    setTotal(0);
    setRate(1);
    setVolume(1);
  }, [data.videoId]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onTime = () => {
      setCur(el.currentTime);
      if (el.duration) setTotal(el.duration);
    };
    const onEnded = () => setEnded(true);
    el.addEventListener('play', onPlay);
    el.addEventListener('pause', onPause);
    el.addEventListener('timeupdate', onTime);
    el.addEventListener('ended', onEnded);
    return () => {
      el.removeEventListener('play', onPlay);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('timeupdate', onTime);
      el.removeEventListener('ended', onEnded);
    };
  }, [videoRef, data.videoId]);

  const togglePlay = () => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) el.play().catch(() => {});
    else el.pause();
  };

  const seek = (sec: number) => {
    const el = videoRef.current;
    if (!el || !isFinite(sec)) return;
    el.currentTime = Math.min(el.duration || 0, Math.max(0, sec));
  };

  const cycleRate = () => {
    const i = RATES.indexOf(rate);
    const next = RATES[(i + 1) % RATES.length];
    setRate(next);
    if (videoRef.current) videoRef.current.playbackRate = next;
  };

  const cycleRatio = () => {
    const next = ratio === 'contain' ? 'cover' : 'contain';
    setRatio(next);
    const el = videoRef.current;
    if (el) el.style.objectFit = next;
  };

  const cycleRes = () => {
    const i = RESOLUTIONS.indexOf(res);
    setRes(RESOLUTIONS[(i + 1) % RESOLUTIONS.length]);
  };

  const toggleDanmaku = () => setDanmakuOn((x) => !x);

  const stepEpisode = (dir: number) => {
    const eps = data.episodes;
    const i = eps.findIndex((e) => e.videoId === data.videoId);
    const next = eps[i + dir];
    if (next && !next.needUnlock) onSwitch(next.videoId);
  };

  const clock = (s: number) => {
    if (!isFinite(s)) return '--:--';
    const m = Math.floor(s / 60);
    return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  };

  return (
    <div className="drama-controls">
      <div className="drama-controls-progress" onClick={(e) => {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        seek(((e.clientX - r.left) / r.width) * (total || 0));
      }}>
        <i style={{ width: total ? `${(cur / total) * 100}%` : '0%' }} />
      </div>
      <div className="drama-controls-bar">
        <button className="drama-ctrl" title="上一集" onClick={() => stepEpisode(-1)} disabled={!data.episodes.some((e) => e.index === data.index - 1)}>
          <StepBackwardOutlined />
        </button>
        <button className="drama-ctrl drama-play" title={playing ? '暂停' : '播放'} onClick={togglePlay}>
          {playing ? <PauseOutlined /> : <CaretRightOutlined />}
        </button>
        <button className="drama-ctrl" title="下一集" onClick={() => stepEpisode(1)} disabled={!data.episodes.some((e) => e.index === data.index + 1)}>
          <StepForwardOutlined />
        </button>
        <span className="drama-ctrl-time">{clock(cur)} / {clock(total)}</span>
        <div className="drama-ctrl-spacer" />
        <button className="drama-ctrl" title={`倍速 ${rate}x`} onClick={cycleRate}>
          {rate}x
        </button>
        <button className="drama-ctrl" title={`画面比例 ${ratio === 'contain' ? '填充' : '裁切'}`} onClick={cycleRatio}>
          <SwapOutlined />
        </button>
        <Popover title="分辨率" content={RESOLUTIONS.map((r) => (
          <button key={r} className={res === r ? ' active' : ''} onClick={() => setRes(r)}>{r}</button>
        ))} trigger="click" placement="top">
          <button className="drama-ctrl" title="分辨率">{res}</button>
        </Popover>
        <button className="drama-ctrl" title="弹幕开关" onClick={toggleDanmaku}>
          {danmakuOn ? '弹' : '弹关'}
        </button>
        <button
          className="drama-ctrl"
          title="音量"
          onClick={() => {
            const el = videoRef.current;
            if (!el) return;
            const next = volume > 0 ? 0 : 1;
            setVolume(next);
            el.volume = next;
          }}
        >
          <SoundOutlined />
        </button>
        <button className="drama-ctrl" title="全屏" onClick={() => {
          const el = videoRef.current;
          if (!el) return;
          if (document.fullscreenElement) document.exitFullscreen();
          else el.parentElement?.requestFullscreen?.();
        }}>
          <FullscreenOutlined />
        </button>
      </div>
    </div>
  );
}
