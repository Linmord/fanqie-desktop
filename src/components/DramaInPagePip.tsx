import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { CaretRightOutlined, CloseOutlined, PauseOutlined } from '@ant-design/icons';
import AudioVolumeControl from '@/components/AudioVolumeControl';
import { DanmakuLayer, useDramaDanmaku, type DanmakuClock } from '@/components/DramaDanmaku';
import { dramaStreamUrl } from '@/services/dramaQuality';
import { buildPipQualityOptions } from '@/services/dramaPipStyles';
import { DramaPipPlayerImpl } from '@/services/dramaMedia';
import {
  patchDramaPlayerPrefs,
  readDramaPlayerPrefs,
  writeDramaQualityPreference,
} from '@/services/playbackPrefs';
import {
  buildPipSnapshotLabel,
  clampPipRate,
  clampPipRect,
  fitPipRectToRatio,
  inPagePipSizeForViewport,
  isCurrentPipSeq,
  pipAspectRatio,
  resizePipFromCorner,
  shouldRenderInPagePip,
  type PipCornerRect,
  type DramaPipSnapshot,
} from '@/services/dramaPipLogic';
import { broadcastPipPrefs, useDramaPip } from '@/stores/dramaPip';
import { usePlayerVolume } from '@/stores/playerVolume';

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3] as const;
const MIN_PIP_WIDTH = 168;
const MIN_PIP_HEIGHT = 96;

function fmtClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '--:--';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** 浮窗自己决定倍速：优先用交棒快照里的值，回落本地偏好，再钳到合法区间。 */
function pipRateFrom(rate: unknown, fallback: unknown): number {
  const value = typeof rate === 'number' && Number.isFinite(rate) ? rate : fallback;
  return clampPipRate(value);
}

function streamUrlFor(snap: DramaPipSnapshot): string {
  const online = typeof navigator === 'undefined' ? true : navigator.onLine;
  return dramaStreamUrl(snap.videoId, snap.quality || snap.effectiveQuality, online);
}

function sourceKeyOf(snap: DramaPipSnapshot): string {
  return `${snap.videoId}|${snap.quality}|${snap.effectiveQuality}`;
}

/** 页内画中画：离开短剧播放页时收成浮窗继续播（浏览器模式点画中画按钮已改走原生视频 PiP）。一个浮窗即一个 <video> 独立播放器。 */
export default function DramaInPagePip() {
  const nav = useNavigate();
  const mode = useDramaPip((s) => s.mode);
  const seq = useDramaPip((s) => s.seq);
  // 主播放模式（mode === 'main'）下快照每 1.5s 更新一次，但浮窗此时不渲染；
  // selector 在主模式返回 null 保持引用不变，避免隐藏的浮窗跟着主播放每 1.5s 重渲染。
  const snapshot = useDramaPip((s) => (s.mode === 'main' ? null : s.snapshot));
  const exitPip = useDramaPip((s) => s.exitPip);
  const updateSnapshot = useDramaPip((s) => s.updateSnapshot);
  const volume = usePlayerVolume((s) => s.volume);
  const muted = usePlayerVolume((s) => s.muted);
  const syncFromElement = usePlayerVolume((s) => s.syncFromElement);

  const boxRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<DramaPipPlayerImpl | null>(null);
  const clockRef = useRef<DanmakuClock | null>(null);
  const hideToolsTimer = useRef(0);
  /** 已加载的源标识（集 + 清晰度）：切清晰度时原地换源，不重建元素、不产生第二条音轨 */
  const loadedSourceRef = useRef('');
  const rateRef = useRef(1);
  /** 快照进度回写节流：浮窗每秒最多写一次 store，交棒时进度不落后 */
  const lastSnapWriteRef = useRef(0);
  /** video 宿主节点：用 state 承接回调 ref，避免「先渲染 null 再 setRect」的时序让 video 永远建不出来（黑屏） */
  const [hostEl, setHostEl] = useState<HTMLDivElement | null>(null);
  const hostRef = useCallback((node: HTMLDivElement | null) => { setHostEl(node); }, []);
  const [playing, setPlaying] = useState(false);
  const [cur, setCur] = useState(0);
  const [total, setTotal] = useState(0);
  const [ready, setReady] = useState(false);
  const [clockReady, setClockReady] = useState(false);
  /** 播放器元素代次：重建后让弹幕层重新挂到新元素上 */
  const [clockVersion, setClockVersion] = useState(0);
  const [toolsVisible, setToolsVisible] = useState(true);
  const [rateOpen, setRateOpen] = useState(false);
  const [qualityOpen, setQualityOpen] = useState(false);
  const [hasError, setHasError] = useState('');
  const [rect, setRect] = useState<PipCornerRect | null>(null);
  /** 真实 video 元数据给出的宽高比：横竖屏/不同剧之间切换后浮窗要跟着变，不能停在打开那一刻的比例 */
  const [videoRatio, setVideoRatio] = useState(0);
  const dragRef = useRef<{ corner: 'nw' | 'ne' | 'sw' | 'se'; start: PipCornerRect; pointerId: number } | null>(null);
  const moveRef = useRef<{ startX: number; startY: number; left: number; top: number; pointerId: number; moved: boolean } | null>(null);
  const suppressClickRef = useRef(false);

  // 离开短剧播放页时收成页内浮窗（mode=inpage + 快照）；同一时刻只有这一份浮窗。
  const visible = shouldRenderInPagePip(mode, snapshot);
  const snapshotRatio = pipAspectRatio({
    width: snapshot?.width,
    height: snapshot?.height,
    portrait: snapshot?.portrait,
  });
  const ratio = videoRatio > 0 ? videoRatio : snapshotRatio;
  const ratioRef = useRef(ratio);
  ratioRef.current = ratio;

  const showTools = useCallback(() => {
    setToolsVisible(true);
    window.clearTimeout(hideToolsTimer.current);
    hideToolsTimer.current = window.setTimeout(() => setToolsVisible(false), 2800);
  }, []);

  // 浮窗自己的弹幕流：和主播放器同一个接口/归一化，开关状态跟随快照（主播放器）。
  const danmaku = useDramaDanmaku({
    videoId: snapshot?.videoId || '',
    seriesId: snapshot?.seriesId || '',
    durationSeconds: total,
  });

  useEffect(() => () => window.clearTimeout(hideToolsTimer.current), []);

  // 浮窗位置与尺寸：打开时按「当前视频实际比例」算，存续期间随比例/视口变化实时重整（含横竖屏切换）。
  useEffect(() => {
    if (!visible) {
      setRect(null);
      setVideoRatio(0);
      return undefined;
    }
    const apply = () => {
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      const current = ratioRef.current;
      setRect((prev) => {
        if (!prev) {
          const size = inPagePipSizeForViewport({ viewportWidth: viewport.width, viewportHeight: viewport.height, ratio: current });
          return {
            left: Math.max(8, viewport.width - size.width - 16),
            top: Math.max(8, viewport.height - size.height - 16),
            width: size.width,
            height: size.height,
          };
        }
        const next = fitPipRectToRatio(prev, current, viewport, { minWidth: MIN_PIP_WIDTH, minHeight: MIN_PIP_HEIGHT });
        if (next.left === prev.left && next.top === prev.top && next.width === prev.width && next.height === prev.height) return prev;
        return next;
      });
    };
    apply();
    const onViewport = () => apply();
    window.addEventListener('resize', onViewport);
    window.addEventListener('orientationchange', onViewport);
    return () => {
      window.removeEventListener('resize', onViewport);
      window.removeEventListener('orientationchange', onViewport);
    };
    // ratio 变化（真实元数据到位 / 交棒快照换了剧或横竖屏）时要重算，所以它必须是依赖
  }, [visible, ratio]);

  // 起播：独立 video 元素。seq 变化或快照那一集变化时重挂载，旧播放器销毁，避免双音轨。
  useEffect(() => {
    if (!visible || !snapshot || !hostEl) return undefined;
    const mySeq = seq;
    const snap = snapshot;
    let cancelled = false;
    hostEl.replaceChildren();
    setReady(false);
    setClockReady(false);
    setHasError('');
    setCur(snap.time || 0);
    setTotal(0);
    const player = new DramaPipPlayerImpl(() => undefined);
    playerRef.current = player;
    const video = player.getVideoElement();
    clockRef.current = video;
    hostEl.appendChild(video);

    // 一建立就先把「单一事实源」里的音量（含静音）、倍速灌进新链路，再开始跟随同步。
    const prefs = readDramaPlayerPrefs();
    const volumeState = usePlayerVolume.getState();
    rateRef.current = pipRateFrom(snap.rate, prefs.rate);
    player.setVolume(volumeState.muted ? 0 : volumeState.volume);
    player.setMuted(volumeState.muted);
    player.setRate(rateRef.current);

    const alive = () => !cancelled && isCurrentPipSeq(mySeq, useDramaPip.getState().seq);
    const syncPlaying = () => { if (!cancelled) setPlaying(!video.paused); };
    const syncTime = () => {
      if (cancelled) return;
      setCur(video.currentTime || 0);
      setTotal(video.duration || 0);
      // 浮窗是 inpage 期间的权威：把进度/播放态持续写回快照，播放页上点画中画按钮退出时
      // 按它交棒（goBackToPlayer 直接读自己的播放器，不依赖这里）。
      const nowMs = Date.now();
      if (nowMs - lastSnapWriteRef.current < 1000) return;
      lastSnapWriteRef.current = nowMs;
      if (isCurrentPipSeq(mySeq, useDramaPip.getState().seq)) {
        updateSnapshot({ time: video.currentTime || 0, playing: !video.paused });
      }
    };
    const readRatio = () => {
      if (cancelled) return;
      const w = video.videoWidth;
      const h = video.videoHeight;
      if (w > 0 && h > 0) setVideoRatio(w / h);
    };
    const markReady = () => {
      if (cancelled) return;
      setReady(true);
      // 换源/重建后 playbackRate 会回到 defaultPlaybackRate，这里再统一补一次，保证倍速真生效。
      player.setRate(rateRef.current);
      readRatio();
    };
    const onVol = () => {
      if (!alive()) return;
      syncFromElement(video.volume, video.muted);
    };
    const onEnded = () => {
      if (!alive()) return;
      // 自动连播下一集（付费集不跳）
      const live = useDramaPip.getState().snapshot;
      if (!live?.episodes || !live.autoNext) return;
      const at = live.episodes.findIndex((e) => e.videoId === live.videoId);
      const nxt = live.episodes[at + 1];
      if (nxt && !nxt.needUnlock) {
        useDramaPip.getState().updateSnapshot({ videoId: nxt.videoId, index: nxt.index, time: 0, playing: true });
      }
    };

    // 起播失败（片源还没转好/网络抖动）先自动重试一次，仍失败才提示，避免一开窗就是黑的。
    const load = (isRetry: boolean) => {
      loadedSourceRef.current = sourceKeyOf(snap);
      void player.loadSource(streamUrlFor(snap)).then(() => {
        if (!alive()) return;
        if (snap.time > 0) player.seek(snap.time);
        player.setRate(rateRef.current);
        if (snap.playing) void player.play().catch(() => undefined);
        syncTime();
        syncPlaying();
        readRatio();
        markReady();
      }).catch((err: unknown) => {
        if (cancelled) return;
        if (!isRetry) {
          window.setTimeout(() => { if (!cancelled) load(true); }, 300);
          return;
        }
        setHasError(err instanceof Error ? err.message : '播放失败');
      });
    };

    player.on('playing', () => { syncPlaying(); markReady(); });
    player.on('played', syncPlaying);
    player.on('paused', syncPlaying);
    player.on('ended', onEnded);
    player.on('error', () => { if (!cancelled) setHasError('这一集暂时播不了，可点右上角回到播放页重试'); });
    player.on('volumeChange', onVol);
    video.addEventListener('timeupdate', syncTime);
    video.addEventListener('seeked', syncTime);
    video.addEventListener('durationchange', syncTime);
    video.addEventListener('loadedmetadata', readRatio);
    video.addEventListener('loadeddata', markReady);
    video.addEventListener('canplay', markReady);
    video.addEventListener('resize', readRatio);

    setClockReady(true);
    setClockVersion((v) => v + 1);
    load(false);
    showTools();

    return () => {
      cancelled = true;
      video.removeEventListener('timeupdate', syncTime);
      video.removeEventListener('seeked', syncTime);
      video.removeEventListener('durationchange', syncTime);
      video.removeEventListener('loadedmetadata', readRatio);
      video.removeEventListener('loadeddata', markReady);
      video.removeEventListener('canplay', markReady);
      video.removeEventListener('resize', readRatio);
      player.clearListeners();
      player.detachVideo();
      player.dispose();
      if (playerRef.current === player) playerRef.current = null;
      if (clockRef.current === video) clockRef.current = null;
      loadedSourceRef.current = '';
      setClockReady(false);
      setReady(false);
    };
    // snapshot 的 episodes/index 只在换集时走 updateSnapshot 触发重挂载；time/playing 的变化走同步事件
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, seq, hostEl, snapshot?.seriesId, snapshot?.videoId]);

  // 清晰度切换：同一个 video 原地换源（单元素 → 不双音轨），换完 seek 回原进度并保持播放态/倍速。
  useEffect(() => {
    if (!visible || !snapshot) return undefined;
    const player = playerRef.current;
    if (!player) return undefined;
    const snap = snapshot;
    const key = sourceKeyOf(snap);
    if (!loadedSourceRef.current || loadedSourceRef.current === key) return undefined;
    const mySeq = seq;
    let cancelled = false;
    let retried = false;
    const video = player.getVideoElement();
    const resumeAt = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    const wasPlaying = !video.paused;
    const apply = () => {
      loadedSourceRef.current = key;
      setReady(false);
      void player.loadSource(streamUrlFor(snap)).then(() => {
        if (cancelled || !isCurrentPipSeq(mySeq, useDramaPip.getState().seq)) return;
        if (resumeAt > 0) player.seek(resumeAt);
        player.setRate(rateRef.current);
        if (wasPlaying) void player.play().catch(() => undefined);
        setReady(true);
        setTotal(video.duration || 0);
      }).catch(() => {
        if (cancelled) return;
        if (!retried) {
          retried = true;
          window.setTimeout(apply, 300);
          return;
        }
        setHasError('清晰度切换失败，可点右上角回到播放页重试');
      });
    };
    apply();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, snapshot?.videoId, snapshot?.quality, snapshot?.effectiveQuality]);

  // 播放状态从主窗体同步过来时跟随：只在 snapshot 的 playing 变化时驱动本浮窗。
  useEffect(() => {
    const player = playerRef.current;
    if (!player || !visible || !snapshot) return;
    if (!isCurrentPipSeq(seq, useDramaPip.getState().seq)) return;
    if (snapshot.playing && player.paused) void player.play().catch(() => undefined);
    if (!snapshot.playing && !player.paused) player.pause();
  }, [snapshot?.playing, visible, seq]);

  // 倍速跟随快照（主窗/另一窗口改了倍速这里也跟上），并确保落在真正在播的元素上。
  useEffect(() => {
    if (!visible || !snapshot) return;
    const next = pipRateFrom(snapshot.rate, readDramaPlayerPrefs().rate);
    rateRef.current = next;
    playerRef.current?.setRate(next);
  }, [visible, snapshot?.rate]);

  // 音量：本窗 store 变了就推给浮窗 <video>（跨窗同步由 pipVolumeSync 统一负责，这里只负责落地到元素）。
  useEffect(() => {
    const player = playerRef.current;
    if (!player) return;
    player.setVolume(muted ? 0 : volume);
    player.setMuted(muted);
  }, [volume, muted]);

  const togglePlay = useCallback(() => {
    const player = playerRef.current;
    if (!player) return;
    if (player.paused) void player.play().catch(() => undefined);
    else player.pause();
  }, []);

  const applyRate = (value: number) => {
    const next = clampPipRate(value);
    setRateOpen(false);
    rateRef.current = next;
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

  const applyQuality = (next: string) => {
    setQualityOpen(false);
    const snap = useDramaPip.getState().snapshot;
    if (!snap) return;
    const label = next.trim();
    // 取向内自动档实际落到的清晰度，保证换源地址和「自动」一致
    const effective = label || snap.effectiveQuality;
    writeDramaQualityPreference(label);
    broadcastPipPrefs({ quality: label });
    updateSnapshot({ quality: label, effectiveQuality: effective });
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
        ratio: ratioRef.current,
        minWidth: MIN_PIP_WIDTH,
        minHeight: MIN_PIP_HEIGHT,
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

  const danmakuOn = snapshot.danmakuOn === true;
  const qualityOptions = snapshot.resolutions || [];
  // 按钮上放短标签（窄浮窗里不能太长），完整档位放 title
  const qualityLabel = snapshot.quality ? (snapshot.effectiveQuality || snapshot.quality) : '自动';
  const qualityTitle = snapshot.quality
    ? `分辨率：${snapshot.effectiveQuality || snapshot.quality}`
    : `分辨率：自动${snapshot.effectiveQuality ? `（${snapshot.effectiveQuality}）` : ''}`;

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
      {snapshot.danmakuOn && clockReady && (
        <DanmakuLayer
          clockRef={clockRef}
          clockKey={clockVersion}
          videoId={snapshot.videoId}
          items={danmaku.items}
          loading={danmaku.loading}
          error={danmaku.error}
          enabled
          emojis={danmaku.emojis}
          self={null}
          className="drama-inpage-pip-danmaku"
          travelPx={rect.width}
        />
      )}
      <div className="drama-inpage-pip-scrim" aria-hidden="true" />
      {!ready && !hasError && (
        <div className="drama-inpage-pip-loading" role="status">
          <i />
          <span>加载中…</span>
        </div>
      )}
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
      <div className={`drama-inpage-pip-tools${toolsVisible || rateOpen || qualityOpen ? ' show' : ''}`}>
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
          className={`drama-inpage-pip-tool${snapshot.quality ? ' active' : ''}`}
          title={qualityTitle}
          aria-label={qualityTitle}
          aria-expanded={qualityOpen}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); setQualityOpen((v) => !v); setRateOpen(false); showTools(); }}
        >
          {qualityLabel}
        </button>
        <button
          type="button"
          className={`drama-inpage-pip-tool${danmakuOn ? ' on' : ''}`}
          title={danmakuOn ? '关闭弹幕' : '打开弹幕'}
          aria-label={danmakuOn ? '关闭弹幕' : '打开弹幕'}
          aria-pressed={danmakuOn}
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
          onClick={(e) => { e.stopPropagation(); setRateOpen((v) => !v); setQualityOpen(false); showTools(); }}
        >
          {snapshot.rate}x
        </button>
        <AudioVolumeControl placement="top" className="drama-inpage-pip-volume" onOpenChange={() => showTools()} />
      </div>
      {qualityOpen && (
        <div className="drama-inpage-pip-quality-menu" role="group" aria-label="分辨率" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
          {buildPipQualityOptions(
            qualityOptions.map((label) => ({ label })),
            snapshot.quality,
            snapshot.effectiveQuality || '',
          ).map((option) => (
            <button
              key={option.value || 'auto'}
              type="button"
              className={option.active ? 'active' : ''}
              onClick={(e) => { e.stopPropagation(); applyQuality(option.value); }}
            >
              {option.label}
            </button>
          ))}
          {!qualityOptions.length && (
            <span className="drama-inpage-pip-quality-empty">当前片源仅单一画质</span>
          )}
        </div>
      )}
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
      {ready && !playing && !hasError && (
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

// 浮窗样式：内嵌在应用根部，z-index 高于普通页面内容/侧栏，但低于 antd 弹层（Modal 1000 / message 1010），避免盖住登录弹窗和全局提示。
export const DRAMA_INPAGE_PIP_CSS = `
.drama-inpage-pip {
  position: fixed;
  z-index: 990;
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
.drama-inpage-pip-danmaku.drama-danmaku-layer { z-index: 2; }
.drama-inpage-pip-danmaku .drama-danmaku-item {
  font-size: clamp(11px, 3.6vw, 15px);
  animation-name: drama-inpage-danmaku-scroll;
}
.drama-inpage-pip-danmaku .drama-danmaku-empty { bottom: 46px; font-size: 10px; }
@keyframes drama-inpage-danmaku-scroll {
  from { transform: translate3d(0, 0, 0); }
  to { transform: translate3d(calc(-100% - var(--danmaku-travel, 320px)), 0, 0); }
}
.drama-inpage-pip-loading {
  position: absolute; inset: 0; z-index: 3;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px;
  background: rgba(4,6,10,.55); color: rgba(255,255,255,.9);
  font-size: 12px; letter-spacing: .02em; pointer-events: none;
}
.drama-inpage-pip-loading i {
  width: 22px; height: 22px; border-radius: 50%;
  border: 2px solid rgba(255,255,255,.22); border-top-color: var(--accent, #d97757);
  animation: drama-inpage-pip-spin .8s linear infinite;
}
@keyframes drama-inpage-pip-spin { to { transform: rotate(360deg); } }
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
  /* 浮窗被拖窄时按钮换行往上排，而不是被 overflow:hidden 裁掉 */
  flex-wrap: wrap-reverse; row-gap: 4px;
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
.drama-inpage-pip-title { overflow: hidden; max-width: 32%; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: rgba(255,255,255,.92); text-shadow: 0 1px 3px rgba(0,0,0,.8); }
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
.drama-inpage-pip-quality-menu {
  position: absolute; right: 10px; bottom: 48px; z-index: 6;
  display: grid; grid-template-columns: repeat(2, minmax(64px, auto)); gap: 5px; padding: 6px;
  max-width: calc(100% - 20px); max-height: 60%; overflow: auto;
  border: 1px solid rgba(255,255,255,.14); border-radius: 12px;
  background: rgba(14,16,22,.94); box-shadow: 0 10px 28px rgba(0,0,0,.46);
}
.drama-inpage-pip-quality-menu button { height: 28px; padding: 0 8px; border: 1px solid rgba(255,255,255,.1); border-radius: 7px; background: transparent; color: rgba(255,255,255,.82); font-family: inherit; font-size: 11px; font-variant-numeric: tabular-nums; cursor: pointer; }
.drama-inpage-pip-quality-menu button.active { border-color: color-mix(in srgb, var(--accent, #d97757) 72%, transparent); background: color-mix(in srgb, var(--accent, #d97757) 24%, transparent); color: #fff; font-weight: 700; }
.drama-inpage-pip-quality-empty { grid-column: 1 / -1; font-size: 10px; color: rgba(255,255,255,.7); }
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
  .drama-inpage-pip-title { max-width: 22%; }
}
`;
