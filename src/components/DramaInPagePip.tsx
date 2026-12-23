import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { CaretRightOutlined, CloseOutlined, PauseOutlined } from '@ant-design/icons';
import AudioVolumeControl from '@/components/AudioVolumeControl';
import { dramaStreamUrl } from '@/services/dramaQuality';
import { DramaPipPlayerImpl } from '@/services/dramaMedia';
import { patchDramaPlayerPrefs, readDramaPlayerPrefs } from '@/services/playbackPrefs';
import {
  buildPipSnapshotLabel,
  clampPipRate,
  clampPipRect,
  inPagePipSizeForViewport,
  isCurrentPipSeq,
  resizePipFromCorner,
  type PipCornerRect,
} from '@/services/dramaPipLogic';
import { broadcastPipPrefs, broadcastPipVolume, onPipSyncFromOtherWindow, useDramaPip } from '@/stores/dramaPip';
import { hydratePlayerVolumeFromOtherWindow, usePlayerVolume } from '@/stores/playerVolume';

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3] as const;

function fmtClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '--:--';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}
/** 页内画中画：离开短剧播放页后，浮在右下角继续播（YouTube 式）。一个浮窗即一个 <video> 独立播放器。 */
export default function DramaInPagePip() {
  const loc = useLocation();
  const nav = useNavigate();
  const mode = useDramaPip((s) => s.mode);
  const seq = useDramaPip((s) => s.seq);
  const snapshot = useDramaPip((s) => s.snapshot);
  const exitPip = useDramaPip((s) => s.exitPip);
  const updateSnapshot = useDramaPip((s) => s.updateSnapshot);
  const volume = usePlayerVolume((s) => s.volume);
  const muted = usePlayerVolume((s) => s.muted);

  const syncFromElement = usePlayerVolume((s) => s.syncFromElement);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<DramaPipPlayerImpl | null>(null);
  const hideToolsTimer = useRef(0);
  const [playing, setPlaying] = useState(false);
  const [cur, setCur] = useState(0);
  const [total, setTotal] = useState(0);
  const [toolsVisible, setToolsVisible] = useState(true);
  const [rateOpen, setRateOpen] = useState(false);
  const [hasError, setHasError] = useState('');
  const [rect, setRect] = useState<PipCornerRect | null>(null);
  const dragRef = useRef<{ corner: 'nw' | 'ne' | 'sw' | 'se'; start: PipCornerRect; pointerId: number } | null>(null);
  const moveRef = useRef<{ startX: number; startY: number; left: number; top: number; pointerId: number; moved: boolean } | null>(null);
  const suppressClickRef = useRef(false);

  const onDramaPage = loc.pathname.startsWith('/drama/');
  const visible = mode === 'inpage' && !!snapshot && !onDramaPage;

  const showTools = useCallback(() => {
    setToolsVisible(true);
    window.clearTimeout(hideToolsTimer.current);
    hideToolsTimer.current = window.setTimeout(() => setToolsVisible(false), 2800);
  }, []);

  useEffect(() => () => window.clearTimeout(hideToolsTimer.current), []);

  // 浮窗位置：默认右下角，尺寸按视频比例和视口钳制；窗口变小时重新钳回视口。
  useEffect(() => {
    if (!visible || !snapshot) return undefined;
    const ratio = snapshot.width && snapshot.height ? snapshot.width / snapshot.height : (snapshot.portrait ? 9 / 16 : 16 / 9);
    const place = () => {
      const size = inPagePipSizeForViewport({ viewportWidth: window.innerWidth, viewportHeight: window.innerHeight, ratio });
      setRect((prev) => {
        if (prev) {
          return clampPipRect(prev, { width: window.innerWidth, height: window.innerHeight }, { minWidth: 168, minHeight: 96 });
        }
        return {
          left: Math.max(8, window.innerWidth - size.width - 16),
          top: Math.max(8, window.innerHeight - size.height - 16),
          width: size.width,
          height: size.height,
        };
      });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, snapshot?.seriesId, snapshot?.videoId]);

  // 起播：独立 video 元素。seq 变化或快照的那一集变化时重挂载，旧播放器销毁，避免双音轨。
  useEffect(() => {
    if (!visible || !snapshot) return undefined;
    const host = hostRef.current;
    if (!host) return undefined;
    const mySeq = seq;
    let cancelled = false;
    host.replaceChildren();
    const player = new DramaPipPlayerImpl(() => undefined);
    playerRef.current = player;
    const video = player.getVideoElement();
    host.appendChild(video);
    const prefs = readDramaPlayerPrefs();
    const quality = snapshot.quality;
    const url = dramaStreamUrl(snapshot.videoId, quality || snapshot.effectiveQuality, navigator.onLine);
    player.setRate(clampPipRate(snapshot.rate || prefs.rate));
    player.setVolume(usePlayerVolume.getState().muted ? 0 : usePlayerVolume.getState().volume);
    player.setMuted(usePlayerVolume.getState().muted);

    const syncPlaying = () => { if (!cancelled && isCurrentPipSeq(mySeq, useDramaPip.getState().seq)) setPlaying(!video.paused); };
    const syncTime = () => {
      if (cancelled) return;
      setCur(video.currentTime || 0);
      setTotal(video.duration || 0);
    };
    const onVol = () => {
      if (cancelled || !isCurrentPipSeq(mySeq, useDramaPip.getState().seq)) return;
      syncFromElement(video.volume, video.muted);
    };
    const onErr = () => { if (!cancelled) setHasError('这一集暂时播不了，可点右上角回到播放页重试'); };
    const onEnded = () => {
      if (cancelled || !isCurrentPipSeq(mySeq, useDramaPip.getState().seq)) return;
      // 自动连播下一集（付费集不跳）
      const snap = useDramaPip.getState().snapshot;
      if (!snap?.episodes || !snap.autoNext) return;
      const at = snap.episodes.findIndex((e) => e.videoId === snap.videoId);
      const nxt = snap.episodes[at + 1];
      if (nxt && !nxt.needUnlock) {
        useDramaPip.getState().updateSnapshot({ videoId: nxt.videoId, index: nxt.index, time: 0, playing: true });
      }
    };
    player.on('playing', syncPlaying);
    player.on('played', syncPlaying);
    player.on('paused', syncPlaying);
    player.on('ended', onEnded);
    player.on('error', onErr);
    player.on('volumeChange', onVol);
    video.addEventListener('timeupdate', syncTime);
    video.addEventListener('seeked', syncTime);
    video.addEventListener('durationchange', syncTime);

    setHasError('');
    setCur(snapshot.time || 0);
    void player.loadSource(url).then(() => {
      if (cancelled || !isCurrentPipSeq(mySeq, useDramaPip.getState().seq)) return;
      if (snapshot.time > 0) player.seek(snapshot.time);
      if (snapshot.playing) void player.play().catch(() => undefined);
      syncPlaying();
      syncTime();
    }).catch((err: unknown) => {
      if (!cancelled) setHasError(err instanceof Error ? err.message : '播放失败');
    });
    showTools();

    return () => {
      cancelled = true;
      try { video.removeEventListener('timeupdate', syncTime); } catch { /* ignore */ }
      try { video.removeEventListener('seeked', syncTime); } catch { /* ignore */ }
      try { video.removeEventListener('durationchange', syncTime); } catch { /* ignore */ }
      player.clearListeners();
      player.detachVideo();
      player.dispose();
      playerRef.current = null;
    };
    // snapshot’episodes/index 只在换集时走 updateSnapshot 触发重挂载；time/playing 的变化走同步事件
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, seq, snapshot?.seriesId, snapshot?.videoId]);

  // 播放状态从主窗体同步过来时跟随：只在 snapshot 的 playing 变化时驱动本浮窗（time 仅在换集时走重挂载 seek，避免拖动/中途 seek 被回滚）。
  useEffect(() => {
    const player = playerRef.current;
    if (!player || !visible || !snapshot) return;
    if (!isCurrentPipSeq(seq, useDramaPip.getState().seq)) return;
    if (snapshot.playing && player.paused) void player.play().catch(() => undefined);
    if (!snapshot.playing && !player.paused) player.pause();
  }, [snapshot?.playing, visible, seq]);

  // 音量跨窗/跨模式同步：本窗 store 变了就推给浮窗 <video>，另一窗口改了也同步过来。
  useEffect(() => {
    const player = playerRef.current;
    if (!player) return;
    player.setVolume(muted ? 0 : volume);
    player.setMuted(muted);
  }, [volume, muted]);

  useEffect(() => {
    return onPipSyncFromOtherWindow(
      (v) => {
        hydratePlayerVolumeFromOtherWindow(v.volume, v.muted);
      },
      (p) => {
        if (typeof p.rate === 'number') {
          const next = clampPipRate(p.rate);
          patchDramaPlayerPrefs({ rate: next });
          playerRef.current?.setRate(next);
          updateSnapshot({ rate: next });
        }
        if (typeof p.danmakuOn === 'boolean') {
          patchDramaPlayerPrefs({ danmakuOn: p.danmakuOn });
          updateSnapshot({ danmakuOn: p.danmakuOn });
        }
        if (typeof p.quality === 'string') {
          updateSnapshot({ quality: p.quality });
        }
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 本窗音量变化时广播给独立窗口
  useEffect(() => {
    if (!visible) return;
    broadcastPipVolume(volume, muted);
  }, [volume, muted, visible]);

  const togglePlay = useCallback(() => {
    const player = playerRef.current;
    if (!player) return;
    if (player.paused) void player.play().catch(() => undefined);
    else player.pause();
  }, []);

  const applyRate = (value: number) => {
    const next = clampPipRate(value);
    setRateOpen(false);
    playerRef.current?.setRate(next);
    patchDramaPlayerPrefs({ rate: next });
    broadcastPipPrefs({ rate: next });
    updateSnapshot({ rate: next });
    showTools();
  };

  const toggleDanmaku = () => {
    const snap = useDramaPip.getState().snapshot;
    if (!snap) return;
    const next = !snap.danmakuOn;
    patchDramaPlayerPrefs({ danmakuOn: next });
    broadcastPipPrefs({ danmakuOn: next });
    updateSnapshot({ danmakuOn: next });
    showTools();
  };

  const goBackToPlayer = () => {
    const snap = useDramaPip.getState().snapshot;
    if (!snap) return;
    const player = playerRef.current;
    const time = player ? player.currentTime : snap.time;
    // 先交棒给主播放器（seq 递增）：本浮窗的播放器会在回页竞态中被判定失效并销毁，避免双播。
    const wasPlaying = player ? !player.paused : snap.playing;
    player?.pause();
    useDramaPip.getState().backToMain({
      ...snap,
      time,
      playing: wasPlaying,
    });
    nav(`/drama/${encodeURIComponent(snap.seriesId)}`);
  };

  const closeFloating = () => {
    // 关闭页内浮窗：销毁播放器并回到主播放器状态机（但停播，不双播）
    playerRef.current?.pause();
    exitPip();
  };

  const onBoxPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    showTools();
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('button, input, .drama-inpage-pip-tools, .drama-inpage-pip-corner')) return;
    if (!rect) return;
    moveRef.current = { startX: e.clientX, startY: e.clientY, left: rect.left, top: rect.top, pointerId: e.pointerId, moved: false };
    const move = (ev: PointerEvent) => {
      const m = moveRef.current;
      if (!m || ev.pointerId !== m.pointerId) return;
      // 拖动期间若已交棒回主播放器（seq 失效），只清理监听不改位置（由 up 在 pointerup 时统一摘除）。
      if (!isCurrentPipSeq(seq, useDramaPip.getState().seq)) return;
      const dx = ev.clientX - m.startX;
      const dy = ev.clientY - m.startY;
      if (!m.moved && Math.hypot(dx, dy) < 4) return;
      m.moved = true;
      suppressClickRef.current = true;
      setRect((prev) => (prev ? clampPipRect({ ...prev, left: m.left + dx, top: m.top + dy }, { width: window.innerWidth, height: window.innerHeight }) : prev));
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== moveRef.current?.pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      window.setTimeout(() => { suppressClickRef.current = false; }, 0);
      moveRef.current = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  const onCornerDown = (corner: 'nw' | 'ne' | 'sw' | 'se') => (e: ReactPointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    e.preventDefault();
    if (e.button !== 0 || !rect) return;
    const snap = useDramaPip.getState().snapshot;
    const ratio = snap?.width && snap.height ? snap.width / snap.height : (snap?.portrait ? 9 / 16 : 16 / 9);
    dragRef.current = { corner, start: { ...rect }, pointerId: e.pointerId };
    const move = (ev: PointerEvent) => {
      const d = dragRef.current;
      if (!d || ev.pointerId !== d.pointerId) return;
      if (!isCurrentPipSeq(seq, useDramaPip.getState().seq)) return;
      const next = resizePipFromCorner({
        corner,
        start: d.start,
        pointer: { x: ev.clientX, y: ev.clientY },
        viewport: { width: window.innerWidth, height: window.innerHeight },
        ratio,
        minWidth: 168,
        minHeight: 96,
      });
      setRect(next);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== dragRef.current?.pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      dragRef.current = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  if (!visible || !snapshot || !rect) return null;

  const ratio = snapshot.width && snapshot.height ? snapshot.width / snapshot.height : (snapshot.portrait ? 9 / 16 : 16 / 9);

  return (
    <div
      ref={boxRef}
      className="drama-inpage-pip"
      style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
      role="region"
      aria-label="页内画中画"
      onPointerDown={onBoxPointerDown}
      onPointerMove={showTools}
    >
      <div ref={hostRef} className="drama-inpage-pip-video" />
      <div className="drama-inpage-pip-scrim" aria-hidden="true" />
      <button
        type="button"
        className="drama-inpage-pip-backtop"
        title="回到播放页"
        aria-label="回到播放页"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => { e.stopPropagation(); if (!suppressClickRef.current) goBackToPlayer(); }}
      >
        <CaretRightOutlined />
        <span>回到播放页</span>
      </button>
      <button
        type="button"
        className="drama-inpage-pip-close"
        title="关闭页内画中画"
        aria-label="关闭页内画中画"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => { e.stopPropagation(); if (!suppressClickRef.current) closeFloating(); }}
      >
        <CloseOutlined />
      </button>
      <div className={`drama-inpage-pip-tools${toolsVisible || rateOpen ? ' show' : ''}`}>
        <button
          type="button"
          className="drama-inpage-pip-tool"
          title={playing ? '暂停' : '播放'}
          aria-label={playing ? '暂停' : '播放'}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); togglePlay(); }}
        >
          {playing ? <PauseOutlined /> : <CaretRightOutlined />}
        </button>
        <span className="drama-inpage-pip-title" title={buildPipSnapshotLabel(snapshot)}>
          {buildPipSnapshotLabel(snapshot)}
        </span>
        <span className="drama-inpage-pip-time">{fmtClock(cur)} / {fmtClock(total)}</span>
        <div className="drama-inpage-pip-spacer" />
        <button
          type="button"
          className={`drama-inpage-pip-tool${snapshot.danmakuOn ? ' on' : ''}`}
          title={snapshot.danmakuOn ? '关闭弹幕' : '打开弹幕'}
          aria-label={snapshot.danmakuOn ? '关闭弹幕' : '打开弹幕'}
          aria-pressed={snapshot.danmakuOn}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); toggleDanmaku(); }}
        >
          弹
        </button>
        <button
          type="button"
          className={`drama-inpage-pip-tool${snapshot.rate !== 1 ? ' active' : ''}`}
          title={`倍速 ${snapshot.rate}x`}
          aria-label={`倍速 ${snapshot.rate}x`}
          aria-expanded={rateOpen}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); setRateOpen((v) => !v); showTools(); }}
        >
          {snapshot.rate}x
        </button>
        <AudioVolumeControl placement="top" className="drama-inpage-pip-volume" onOpenChange={() => showTools()} />
      </div>
      {rateOpen && (
        <div className="drama-inpage-pip-rate-menu" role="group" aria-label="倍速" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
          {RATES.map((value) => (
            <button
              key={value}
              type="button"
              className={value === snapshot.rate ? 'active' : ''}
              onClick={(e) => { e.stopPropagation(); applyRate(value); }}
            >
              {value}x
            </button>
          ))}
        </div>
      )}
      {hasError && <div className="drama-inpage-pip-error" role="alert">{hasError}</div>}
      {!playing && !hasError && (
        <button
          type="button"
          className="drama-inpage-pip-bigplay"
          aria-label="播放"
          title="播放"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); if (!suppressClickRef.current) togglePlay(); }}
        >
          <CaretRightOutlined />
        </button>
      )}
      {(['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
        <button
          key={corner}
          type="button"
          className={`drama-inpage-pip-corner ${corner}`}
          aria-label={`拖动${corner === 'nw' ? '左上角' : corner === 'ne' ? '右上角' : corner === 'sw' ? '左下角' : '右下角'}调整大小`}
          title="拖动调整大小"
          onPointerDown={onCornerDown(corner)}
        />
      ))}
      <span className="drama-inpage-pip-ratio" aria-hidden="true">{ratio.toFixed(2)}</span>
    </div>
  );
}

// 浮窗样式：内嵌在应用根部，z-index 高于正文与侧栏；窄宽时自动缩小留白给切集条。
export const DRAMA_INPAGE_PIP_CSS = `
.drama-inpage-pip {
  position: fixed;
  z-index: 1200;
  overflow: hidden;
  border-radius: 12px;
  background: #000;
  box-shadow: 0 18px 48px rgba(0,0,0,.55), 0 0 0 1px rgba(255,255,255,.12);
  color: #fff;
  touch-action: none;
  user-select: none;
}
.drama-inpage-pip-video { position: absolute; inset: 0; background: #000; }
.drama-inpage-pip-video video { display: block; width: 100% !important; height: 100% !important; object-fit: contain !important; background: #000; }
.drama-inpage-pip-scrim { position: absolute; inset: 0; pointer-events: none; background: linear-gradient(180deg, rgba(0,0,0,.38), transparent 34%, transparent 62%, rgba(0,0,0,.45)); }
.drama-inpage-pip-backtop {
  position: absolute; top: 8px; right: 40px; z-index: 5;
  display: inline-flex; align-items: center; gap: 4px;
  height: 28px; padding: 0 10px; border: 1px solid rgba(255,255,255,.25); border-radius: 999px;
  background: rgba(10,12,18,.66); color: #fff; font-size: 12px; cursor: pointer;
  backdrop-filter: blur(8px);
}
.drama-inpage-pip-backtop:hover { background: rgba(20,22,30,.9); }
.drama-inpage-pip-close {
  position: absolute; top: 8px; right: 8px; z-index: 5;
  display: inline-flex; align-items: center; justify-content: center;
  width: 28px; height: 28px; padding: 0; border: 1px solid rgba(255,255,255,.25); border-radius: 50%;
  background: rgba(10,12,18,.66); color: #fff; font-size: 12px; cursor: pointer;
  backdrop-filter: blur(8px);
}
.drama-inpage-pip-close:hover { background: rgba(20,22,30,.9); }
.drama-inpage-pip-tools {
  position: absolute; left: 8px; right: 8px; bottom: 8px; z-index: 5;
  display: flex; align-items: center; gap: 6px;
  opacity: 0; pointer-events: none; transition: opacity .18s ease;
}
.drama-inpage-pip:hover .drama-inpage-pip-tools,
.drama-inpage-pip-tools.show { opacity: 1; pointer-events: auto; }
.drama-inpage-pip-tool {
  display: inline-flex; align-items: center; justify-content: center;
  min-width: 30px; height: 30px; padding: 0 8px;
  border: 1px solid rgba(255,255,255,.22); border-radius: 999px;
  background: rgba(10,12,18,.62); color: rgba(255,255,255,.85);
  font-family: inherit; font-size: 12px; font-variant-numeric: tabular-nums; cursor: pointer;
  backdrop-filter: blur(8px);
}
.drama-inpage-pip-tool.on, .drama-inpage-pip-tool.active { border-color: color-mix(in srgb, var(--accent, #d97757) 72%, transparent); background: color-mix(in srgb, var(--accent, #d97757) 82%, #000); color: #fff; }
.drama-inpage-pip-title { overflow: hidden; max-width: 38%; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: rgba(255,255,255,.92); text-shadow: 0 1px 3px rgba(0,0,0,.8); }
.drama-inpage-pip-time { font-size: 11px; font-variant-numeric: tabular-nums; color: rgba(255,255,255,.85); text-shadow: 0 1px 3px rgba(0,0,0,.8); white-space: nowrap; }
.drama-inpage-pip-spacer { flex: 1; }
.drama-inpage-pip-volume .audio-btn { min-width: 30px; height: 30px; border-radius: 999px; background: rgba(10,12,18,.62); border: 1px solid rgba(255,255,255,.22); color: #fff; }
.drama-inpage-pip-rate-menu {
  position: absolute; right: 10px; bottom: 48px; z-index: 6;
  display: grid; grid-template-columns: repeat(4, 38px); gap: 5px; padding: 6px;
  border: 1px solid rgba(255,255,255,.14); border-radius: 12px;
  background: rgba(14,16,22,.94); box-shadow: 0 10px 28px rgba(0,0,0,.46);
}
.drama-inpage-pip-rate-menu button { height: 28px; border: 1px solid rgba(255,255,255,.1); border-radius: 7px; background: transparent; color: rgba(255,255,255,.82); font-family: inherit; font-size: 11px; font-variant-numeric: tabular-nums; cursor: pointer; }
.drama-inpage-pip-rate-menu button.active { border-color: color-mix(in srgb, var(--accent, #d97757) 72%, transparent); background: color-mix(in srgb, var(--accent, #d97757) 24%, transparent); color: #fff; font-weight: 700; }
.drama-inpage-pip-error { position: absolute; left: 12px; right: 12px; bottom: 48px; z-index: 5; padding: 8px 10px; border-radius: 8px; background: rgba(120,20,20,.82); color: #fff; font-size: 12px; text-align: center; }
.drama-inpage-pip-bigplay {
  position: absolute; left: 50%; top: 50%; z-index: 4;
  display: inline-flex; align-items: center; justify-content: center;
  width: 52px; height: 52px; margin: -26px 0 0 -26px;
  border: 1px solid rgba(255,255,255,.3); border-radius: 50%;
  background: rgba(10,12,18,.6); color: #fff; font-size: 20px; cursor: pointer;
  backdrop-filter: blur(6px);
}
.drama-inpage-pip-corner { position: absolute; width: 22px; height: 22px; border: 0; padding: 0; background: transparent; z-index: 6; touch-action: none; }
.drama-inpage-pip-corner.nw { top: 0; left: 0; cursor: nwse-resize; }
.drama-inpage-pip-corner.ne { top: 0; right: 0; cursor: nesw-resize; }
.drama-inpage-pip-corner.sw { bottom: 0; left: 0; cursor: nesw-resize; }
.drama-inpage-pip-corner.se { bottom: 0; right: 0; cursor: nwse-resize; }
.drama-inpage-pip-corner::after { content: ''; position: absolute; inset: 6px; border-right: 2px solid rgba(255,255,255,.55); border-bottom: 2px solid rgba(255,255,255,.55); border-radius: 0 0 4px 0; }
.drama-inpage-pip-corner.nw::after, .drama-inpage-pip-corner.ne::after { border-bottom: 0; border-top: 2px solid rgba(255,255,255,.55); }
.drama-inpage-pip-corner.nw::after, .drama-inpage-pip-corner.sw::after { border-right: 0; border-left: 2px solid rgba(255,255,255,.55); }
.drama-inpage-pip-ratio { position: absolute; left: 8px; top: 8px; z-index: 4; font-size: 10px; color: rgba(255,255,255,.55); font-variant-numeric: tabular-nums; pointer-events: none; }
@media (max-width: 640px) {
  .drama-inpage-pip { max-width: calc(100vw - 16px); }
  .drama-inpage-pip-title { max-width: 26%; }
}
`;

