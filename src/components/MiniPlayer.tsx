import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  CaretRightFilled, CloseOutlined, HolderOutlined, LoadingOutlined, PauseOutlined, StepBackwardFilled, StepForwardFilled,
} from '@ant-design/icons';
import { useAudio } from '@/stores/audio';

const clock = (s: number) => {
  if (!isFinite(s)) return '--:--';
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};

const POS_KEY = 'fanqie.miniPlayerPos';
const VIEWPORT_GAP = 8;

type Point = { x: number; y: number };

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

/** 全局迷你播放器：离开正文页后留在左下角，音频在后台继续 */
export default function MiniPlayer() {
  const nav = useNavigate();
  const loc = useLocation();
  const {
    open, bookId, bookTitle, chapterId, chapterTitle, chapters, para, currentText,
    playing, loading, time, error, toggle, step, close,
  } = useAudio();

  const [pos, setPos] = useState<Point | null>(() => readPos());
  const [dragging, setDragging] = useState(false);
  const dockRef = useRef<HTMLDivElement>(null);
  const posRef = useRef<Point | null>(pos);
  const hasCustomPosRef = useRef(!!pos);
  const dragRef = useRef<DragState | null>(null);
  const cleanupDragRef = useRef<(() => void) | null>(null);
  const suppressClickRef = useRef(false);
  const aliveRef = useRef(true);

  useEffect(() => {
    posRef.current = pos;
  }, [pos]);

  const hidden = !open || loc.pathname.startsWith(`/reader/${bookId}/`);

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
      const next = clampPos(current ?? fallback, rect.width, rect.height);
      if (posRef.current?.x === next.x && posRef.current?.y === next.y) return;
      posRef.current = next;
      setPos(next);
      if (hasCustomPosRef.current) writePos(next);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [loc.pathname]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      cleanupDragRef.current?.();
    };
  }, []);

  useEffect(() => {
    if (hidden) cleanupDragRef.current?.();
  }, [hidden]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || dragRef.current) return;
    const dock = dockRef.current;
    if (!dock) return;
    const rect = dock.getBoundingClientRect();
    const drag: DragState = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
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
        if (current) writePos(current);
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

  const onClickCapture = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!suppressClickRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    suppressClickRef.current = false;
  };

  if (!open) return null;
  // 正在这本书的正文页：阅读页里有完整听书条，不重复显示
  if (loc.pathname.startsWith(`/reader/${bookId}/`)) return null;

  const idx = chapters.findIndex((c) => c.id === chapterId);
  const pct = isFinite(time.total) && time.total > 0 ? (time.cur / time.total) * 100 : 0;
  const preview = currentText || chapterTitle || '正在准备朗读内容…';
  const previewKey = `${chapterId}:${para}:${preview}`;
  const inReader = loc.pathname.startsWith('/reader/');

  return (
    <div
      ref={dockRef}
      className={`mini-dock${inReader ? ' in-reader' : ''}${dragging ? ' dragging' : ''}`}
      style={pos ? { left: pos.x, top: pos.y } : undefined}
      onPointerDown={onPointerDown}
      onClickCapture={onClickCapture}
    >
      <div className="mini-preview" key={previewKey} title={preview}>
        <div className="mini-preview-label">正在朗读</div>
        <div className="mini-preview-text">{preview}</div>
      </div>
      <div className="mini-player">
        <span className="mini-grip" title="拖动播放器"><HolderOutlined /></span>
        <button className="mini-main" title="回到正文" onClick={() => nav(`/reader/${bookId}/${chapterId}`)}>
          <span className="mini-flag">最近在看</span>
          <span className="mini-title">{bookTitle || '番茄小说'}</span>
          <span className="mini-chapter">{error || chapterTitle}</span>
          <span className="mini-time">{error ? '' : `${clock(time.cur)} / ${clock(time.total)}`}</span>
          <span className="mini-progress"><i style={{ width: `${pct}%` }} /></span>
        </button>
        <div className="mini-actions">
          <button className="audio-btn" title="上一章" disabled={idx <= 0} onClick={() => step(-1)}>
            <StepBackwardFilled />
          </button>
          <button className="audio-btn audio-play mini-play" title={playing ? '暂停' : '播放'} onClick={toggle}>
            {loading ? <LoadingOutlined /> : playing ? <PauseOutlined /> : <CaretRightFilled />}
          </button>
          <button className="audio-btn" title="下一章" disabled={idx < 0 || idx >= chapters.length - 1} onClick={() => step(1)}>
            <StepForwardFilled />
          </button>
          <button className="audio-btn" title="关闭听书" onClick={close}>
            <CloseOutlined />
          </button>
        </div>
      </div>
    </div>
  );
}
