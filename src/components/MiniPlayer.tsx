import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ConfigProvider, Popover } from 'antd';
import {
  CaretLeftFilled, CaretRightFilled, ClockCircleOutlined, CloseOutlined, HolderOutlined, LoadingOutlined, PauseOutlined, StepBackwardFilled, StepForwardFilled,
  ReadOutlined, TeamOutlined, ThunderboltOutlined,
} from '@ant-design/icons';
import { AUDIO_RATES, useAudio } from '@/stores/audio';
import { useReader } from '@/stores/reader';
import { useTheme } from '@/stores/theme';
import {
  readerAntdTheme, readerPopupStyle, readerThemeVars,
} from '@/components/Reader/readerTheme';
import NarrationPanel from '@/components/NarrationPanel';
import AudioVolumeControl from '@/components/AudioVolumeControl';

const clock = (s: number) => {
  if (!isFinite(s)) return '--:--';
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};

const POS_KEY = 'fanqie.miniPlayerPos';
const VIEWPORT_GAP = 8;
const EDGE_SNAP = 24;

type Point = { x: number; y: number };
type DockEdge = 'left' | 'right' | null;

const readPos = (): Point | null => {
  try {
    const raw = localStorage.getItem(POS_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<Point> | null;
    if (
      !value
      || typeof value.x !== 'number'
      || typeof value.y !== 'number'
      || !Number.isFinite(value.x)
      || !Number.isFinite(value.y)
    ) return null;
    return { x: value.x, y: value.y };
  } catch {
    return null;
  }
};

const writePos = (p: Point) => {
  try {
    localStorage.setItem(POS_KEY, JSON.stringify({ x: Math.round(p.x), y: Math.round(p.y) }));
  } catch { /* 存不了就算了 */ }
};

const clampPos = (p: Point, width: number, height: number): Point => {
  const maxX = Math.max(VIEWPORT_GAP, window.innerWidth - width - VIEWPORT_GAP);
  const maxY = Math.max(VIEWPORT_GAP, window.innerHeight - height - VIEWPORT_GAP);
  return {
    x: Math.min(Math.max(p.x, VIEWPORT_GAP), maxX),
    y: Math.min(Math.max(p.y, VIEWPORT_GAP), maxY),
  };
};

const edgeAt = (p: Point, width: number): DockEdge => {
  const maxX = Math.max(VIEWPORT_GAP, window.innerWidth - width - VIEWPORT_GAP);
  if (p.x <= VIEWPORT_GAP + EDGE_SNAP) return 'left';
  if (p.x >= maxX - EDGE_SNAP) return 'right';
  return null;
};

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  left: number;
  top: number;
  width: number;
  height: number;
  moved: boolean;
}

/** 全局迷你播放器：离开正文页后停在左下角，可拖动，音频在后台继续播 */
export default function MiniPlayer() {
  const nav = useNavigate();
  const loc = useLocation();
  const readerTheme = useReader((s) => s.settings.theme);
  const appDark = useTheme((s) => s.dark);
  const themeVars = useMemo(() => readerThemeVars(readerTheme, appDark), [readerTheme, appDark]);
  const antdReaderTheme = useMemo(() => readerAntdTheme(themeVars), [themeVars]);
  const popupStyle = useMemo(() => readerPopupStyle(themeVars), [themeVars]);
  const {
    open, bookId, bookTitle, chapterId, chapterTitle, chapters, currentText, currentTexts,
    playing, loading, time, error, tones, toneKey, changeTone, rate, changeRate, toggle, step, close,
    sleepTimer,
    narrationEpisodes, narrationIndex, narrationItemId,
  } = useAudio();
  const [sleepOpen, setSleepOpen] = useState(false);
  const [narrationOpen, setNarrationOpen] = useState(false);
  const narrationAutoOpened = useRef('');


  const toneItems = ([['narrator', '真人主播'], ['tts', 'AI 朗读']] as const)
    .flatMap(([kind]) => tones.filter((t) => t.kind === kind).map((t) => ({ key: t.key, label: t.title })));
  const sleepActive = (mode: 'chapters' | 'minutes', n: number) =>
    sleepTimer?.mode === mode && sleepTimer.n === n;

  const [pos, setPos] = useState<Point | null>(() => readPos());
  const [dragging, setDragging] = useState(false);
  const [dockEdge, setDockEdge] = useState<DockEdge>(null);
  const [dockPeek, setDockPeek] = useState(false);
  const dockRef = useRef<HTMLDivElement>(null);
  const posRef = useRef<Point | null>(pos);
  const hasCustomPosRef = useRef(!!pos);
  const dragRef = useRef<DragState | null>(null);
  const cleanupDragRef = useRef<(() => void) | null>(null);
  const dockTimerRef = useRef<number | null>(null);
  const suppressClickRef = useRef(false);
  const aliveRef = useRef(true);

  useEffect(() => {
    posRef.current = pos;
  }, [pos]);

  const hidden = !open || loc.pathname.startsWith('/reader/');

  useLayoutEffect(() => {
    if (hidden) return;
    const dock = dockRef.current;
    if (!dock) return;
    const rect = dock.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const fallback = {
      x: loc.pathname.startsWith('/reader/') ? 20 : 240,
      y: window.innerHeight - rect.height - 20,
    };
    const current = hasCustomPosRef.current ? posRef.current : null;
    const next = clampPos(current ?? fallback, rect.width, rect.height);
    posRef.current = next;
    setPos(next);
    setDockEdge(edgeAt(next, rect.width));
    if (hasCustomPosRef.current) writePos(next);
  }, [hidden, loc.pathname]);

  useEffect(() => {
    const onResize = () => {
      const dock = dockRef.current;
      if (!dock) return;
      const rect = dock.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const fallback = {
        x: loc.pathname.startsWith('/reader/') ? 20 : 240,
        y: window.innerHeight - rect.height - 20,
      };
      const current = hasCustomPosRef.current ? posRef.current : null;
      let next = clampPos(current ?? fallback, rect.width, rect.height);
      if (dockEdge === 'left') next = { ...next, x: VIEWPORT_GAP };
      if (dockEdge === 'right') {
        next = { ...next, x: Math.max(VIEWPORT_GAP, window.innerWidth - rect.width - VIEWPORT_GAP) };
      }
      if (posRef.current?.x === next.x && posRef.current?.y === next.y) {
        setDockEdge(edgeAt(next, rect.width));
        return;
      }
      posRef.current = next;
      setPos(next);
      setDockEdge(edgeAt(next, rect.width));
      if (hasCustomPosRef.current) writePos(next);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [dockEdge, loc.pathname]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      cleanupDragRef.current?.();
      if (dockTimerRef.current !== null) window.clearTimeout(dockTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (hidden) {
      cleanupDragRef.current?.();
      setDockPeek(false);
    }
  }, [hidden]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || dragRef.current) return;
    const dock = dockRef.current;
    if (!dock) return;
    const rect = dock.getBoundingClientRect();
    const base = posRef.current || { x: rect.left, y: rect.top };
    const drag: DragState = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      left: base.x,
      top: base.y,
      width: dock.offsetWidth || rect.width,
      height: dock.offsetHeight || rect.height,
      moved: false,
    };
    dragRef.current = drag;

    function cleanup() {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      try {
        if (dock?.hasPointerCapture(drag.pointerId)) dock?.releasePointerCapture(drag.pointerId);
      } catch { /* 指针已经释放 */ }
      if (dragRef.current === drag) dragRef.current = null;
      if (cleanupDragRef.current === cleanup) cleanupDragRef.current = null;
      if (aliveRef.current) setDragging(false);
    }

    function finish(ev: PointerEvent) {
      if (dragRef.current !== drag || ev.pointerId !== drag.pointerId) return;
      if (drag.moved) {
        const current = posRef.current;
        if (current) {
          const maxX = Math.max(VIEWPORT_GAP, window.innerWidth - drag.width - VIEWPORT_GAP);
          const snapped = current.x <= VIEWPORT_GAP + EDGE_SNAP
            ? { ...current, x: VIEWPORT_GAP }
            : current.x >= maxX - EDGE_SNAP
              ? { ...current, x: maxX }
              : current;
          posRef.current = snapped;
          setPos(snapped);
          writePos(snapped);
          setDockEdge(edgeAt(snapped, drag.width));
          setDockPeek(false);
        }
        window.setTimeout(() => { suppressClickRef.current = false; }, 0);
      }
      cleanup();
    }

    function move(ev: PointerEvent) {
      if (dragRef.current !== drag || ev.pointerId !== drag.pointerId) return;
      const dx = ev.clientX - drag.startX;
      const dy = ev.clientY - drag.startY;
      if (!drag.moved) {
        if (Math.hypot(dx, dy) < 4) return;
        drag.moved = true;
        hasCustomPosRef.current = true;
        suppressClickRef.current = true;
        if (dockEdge) {
          if (dockTimerRef.current !== null) window.clearTimeout(dockTimerRef.current);
          setDockEdge(null);
          setDockPeek(false);
        }
        setDragging(true);
        try { dock?.setPointerCapture(ev.pointerId); } catch { /* 指针已经释放 */ }
      }
      const next = clampPos({ x: drag.left + dx, y: drag.top + dy }, drag.width, drag.height);
      posRef.current = next;
      setPos(next);
    }

    cleanupDragRef.current = cleanup;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };

  const onGripPointerDown = (e: ReactPointerEvent<HTMLSpanElement>) => {
    e.stopPropagation();
    e.preventDefault();
    onPointerDown(e as ReactPointerEvent<HTMLDivElement>);
  };

  const openDocked = () => {
    if (!dockEdge) return;
    if (dockTimerRef.current !== null) {
      window.clearTimeout(dockTimerRef.current);
      dockTimerRef.current = null;
    }
    setDockPeek(true);
  };

  const scheduleDockCollapse = () => {
    if (!dockEdge || !dockPeek || dragging) return;
    if (dockTimerRef.current !== null) window.clearTimeout(dockTimerRef.current);
    dockTimerRef.current = window.setTimeout(() => {
      dockTimerRef.current = null;
      setDockPeek(false);
    }, 220);
  };

  if (!open) return null;
  // 任意阅读页都隐藏迷你播放器，避免跨书听书时落在半透明阅读层后面
  if (loc.pathname.startsWith('/reader/')) return null;
  // 听书榜 / 真人讲书的全屏口播稿页已有完整播放器，不再露出迷你播放器
  if (loc.pathname.startsWith('/audio/')) return null;

  const idx = chapters.findIndex((c) => c.id === chapterId);
  const narratorMode = toneKey.startsWith('abook:');
  const narratingFromRank = narratorMode && loc.pathname.startsWith('/book/')
    && new URLSearchParams(loc.search).get('narration') === '1';
  const shouldAutoNarration = narratingFromRank && narrationAutoOpened.current !== `${bookId}:${toneKey}:${chapterId}`;
  if (shouldAutoNarration) narrationAutoOpened.current = `${bookId}:${toneKey}:${chapterId}`;
  const episodeIdx = narrationEpisodes.findIndex((ep) => ep.id === narrationItemId);
  const atEpisode = episodeIdx >= 0 ? episodeIdx : narrationIndex;
  const prevDisabled = narratorMode ? atEpisode <= 0 : idx <= 0;
  const nextDisabled = narratorMode
    ? atEpisode < 0 || atEpisode >= narrationEpisodes.length - 1
    : idx < 0 || idx >= chapters.length - 1;
  const pct = isFinite(time.total) && time.total > 0 ? (time.cur / time.total) * 100 : 0;
  const preview = currentText || chapterTitle || '正在准备朗读内容…';
  // 只在切章时播一次换段动画，段落推进不再整块闪；正文随 para 就地更新、cur 高亮逐段移动
  const previewKey = `${bookId}:${chapterId}`;
  const inReader = loc.pathname.startsWith('/reader/');

  return (
    <ConfigProvider theme={antdReaderTheme}>
    <div
      ref={dockRef}
      className={`mini-dock${inReader ? ' in-reader' : ''}${dragging ? ' dragging' : ''}${(narrationOpen || shouldAutoNarration) ? ' narration-covered' : ''}${dockEdge ? ` docked-${dockEdge}` : ''}${dockPeek ? ' dock-peek' : ''}`}
      aria-hidden={(narrationOpen || shouldAutoNarration) || undefined}
      style={pos ? { left: pos.x, top: pos.y } : undefined}
      onPointerDown={onPointerDown}
      onMouseLeave={scheduleDockCollapse}
    >
      {dockEdge && (
        <button
          type="button"
          className="mini-dock-tab"
          aria-label="展开迷你播放器"
          title="展开迷你播放器"
          onClick={openDocked}
        >
          {dockEdge === 'left' ? <CaretRightFilled /> : <CaretLeftFilled />}
          <span>听</span>
        </button>
      )}
      <div className="mini-preview">
        <div className="mini-preview-track" key={previewKey}>
          <p className="prev">{currentTexts[0]}</p>
          <p className="cur">{preview}</p>
          <p className="next">{currentTexts[2]}</p>
        </div>
      </div>
      <div className="mini-player">
        <span className="mini-grip" title="拖动播放器" onPointerDown={onGripPointerDown}>
          <HolderOutlined />
        </span>
        <button
          className="mini-main"
          title="回到正文"
          onClick={() => nav(`/reader/${bookId}/${chapterId}?listen=1`)}
        >
          <span className="mini-title">{bookTitle || '番茄小说'}</span>
          <span className="mini-chapter">{error || chapterTitle}</span>
          <span className="mini-time">{error ? '' : `${clock(time.cur)} / ${clock(time.total)}`}</span>
          <span
            className="mini-progress"
            title={`${clock(time.cur)} / ${isFinite(time.total) ? clock(time.total) : '--:--'}`}
            role="slider"
            aria-label="播放进度"
            aria-valuemin={0}
            aria-valuemax={isFinite(time.total) && time.total > 0 ? 100 : 0}
            aria-valuenow={pct}
            tabIndex={0}
            onClick={(e) => {
              e.stopPropagation();
              if (!isFinite(time.total) || time.total <= 0) return;
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              const ratio = ((e.clientX - r.left) / r.width) * 100;
              const next = Math.min(100, Math.max(0, ratio));
              useAudio.getState().seek((next / 100) * time.total);
            }}
            onKeyDown={(e) => {
              if (!isFinite(time.total) || time.total <= 0) return;
              const next = Math.min(100, Math.max(0, pct + (e.key === 'ArrowRight' ? 5 : e.key === 'ArrowLeft' ? -5 : 0)));
              if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
              e.preventDefault();
              useAudio.getState().seek((next / 100) * time.total);
            }}
          >
            <i style={{ width: `${pct}%` }} />
          </span>
        </button>
        <div className="mini-actions">
          {narratorMode && (
            <button
              className={`mini-icon-btn${narrationOpen ? ' active' : ''}`}
              title="主播分集与字幕"
              onClick={(e) => {
                e.stopPropagation();
                setNarrationOpen(true);
              }}
            >
              <ReadOutlined />
            </button>
          )}
          <Popover
            trigger="click"
            placement="topRight"
            getPopupContainer={() => document.body}
            styles={{ body: popupStyle }}
            content={(
              <div className="mini-tone-list">
                {toneItems.map((t) => (
                  <button
                    key={t.key}
                    className={`mini-tone-item${t.key === toneKey ? ' active' : ''}`}
                    onClick={() => changeTone(t.key)}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            )}
          >
            <button className="mini-icon-btn" title="音色">
              <TeamOutlined />
            </button>
          </Popover>
          <AudioVolumeControl getPopupContainer={() => document.body} />
          <button
            className="mini-icon-btn"
            title={`倍速 ${rate}x`}
            onClick={() => {
              const i = AUDIO_RATES.indexOf(rate);
              changeRate(AUDIO_RATES[(i + 1) % AUDIO_RATES.length]);
            }}
          >
            <ThunderboltOutlined />
            <span className="mini-rate">{rate}x</span>
          </button>
        <button className="audio-btn" title={narratorMode ? '上一集' : '上一章'} disabled={prevDisabled} onClick={() => step(-1)}>
          <StepBackwardFilled />
        </button>
        <button className="audio-btn audio-play mini-play" title={playing ? '暂停' : '播放'} onClick={toggle}>
          {loading ? <LoadingOutlined /> : playing ? <PauseOutlined /> : <CaretRightFilled />}
        </button>
        <button className="audio-btn" title={narratorMode ? '下一集' : '下一章'} disabled={nextDisabled} onClick={() => step(1)}>
          <StepForwardFilled />
        </button>
        <button className="audio-btn" title="关闭听书" onClick={close}>
          <CloseOutlined />
        </button>
        <Popover
          open={sleepOpen}
          onOpenChange={setSleepOpen}
          trigger="click"
          placement="topRight"
          getPopupContainer={() => document.body}
          styles={{ body: popupStyle }}
          content={(
            <div className="audio-sleep">
              <button
                className={!sleepTimer ? ' active' : ''}
                onClick={() => { useAudio.getState().setSleepTimer(null); setSleepOpen(false); }}
              >
                关闭
              </button>
              <button
                className={sleepActive('chapters', 3) ? ' active' : ''}
                onClick={() => { useAudio.getState().setSleepTimer({ mode: 'chapters', n: 3 }); setSleepOpen(false); }}
              >
                3 章后
              </button>
              <button
                className={sleepActive('minutes', 30) ? ' active' : ''}
                onClick={() => { useAudio.getState().setSleepTimer({ mode: 'minutes', n: 30 }); setSleepOpen(false); }}
              >
                30 分钟后
              </button>
              <div className="audio-sleep-custom">
                <button className={sleepActive('chapters', 1) ? ' active' : ''} onClick={() => { useAudio.getState().setSleepTimer({ mode: 'chapters', n: 1 }); setSleepOpen(false); }}>1 章</button>
                <button className={sleepActive('chapters', 5) ? ' active' : ''} onClick={() => { useAudio.getState().setSleepTimer({ mode: 'chapters', n: 5 }); setSleepOpen(false); }}>5 章</button>
                <button className={sleepActive('chapters', 10) ? ' active' : ''} onClick={() => { useAudio.getState().setSleepTimer({ mode: 'chapters', n: 10 }); setSleepOpen(false); }}>10 章</button>
                <button className={sleepActive('chapters', 20) ? ' active' : ''} onClick={() => { useAudio.getState().setSleepTimer({ mode: 'chapters', n: 20 }); setSleepOpen(false); }}>20 章</button>
              </div>
              <div className="audio-sleep-custom">
                <button className={sleepActive('minutes', 10) ? ' active' : ''} onClick={() => { useAudio.getState().setSleepTimer({ mode: 'minutes', n: 10 }); setSleepOpen(false); }}>10 分</button>
                <button className={sleepActive('minutes', 60) ? ' active' : ''} onClick={() => { useAudio.getState().setSleepTimer({ mode: 'minutes', n: 60 }); setSleepOpen(false); }}>60 分</button>
                <button className={sleepActive('minutes', 90) ? ' active' : ''} onClick={() => { useAudio.getState().setSleepTimer({ mode: 'minutes', n: 90 }); setSleepOpen(false); }}>90 分</button>
                <button className={sleepActive('minutes', 120) ? ' active' : ''} onClick={() => { useAudio.getState().setSleepTimer({ mode: 'minutes', n: 120 }); setSleepOpen(false); }}>120 分</button>
              </div>
            </div>
          )}
        >
          <button className="mini-icon-btn" title="定时关闭">
            <ClockCircleOutlined />
          </button>
        </Popover>
      </div>
    </div>
    <NarrationPanel
      open={narrationOpen || shouldAutoNarration}
      onClose={() => setNarrationOpen(false)}
      themeVars={themeVars}
      antdTheme={antdReaderTheme}
    />
    </div>
    </ConfigProvider>
  );
}
