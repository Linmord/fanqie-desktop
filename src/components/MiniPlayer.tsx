import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ConfigProvider, Select } from 'antd';
import {
  CaretRightFilled, CloseOutlined, HolderOutlined, LoadingOutlined, PauseOutlined, StepBackwardFilled, StepForwardFilled,
} from '@ant-design/icons';
import { useAudio } from '@/stores/audio';
import { useReader } from '@/stores/reader';
import { useTheme } from '@/stores/theme';
import {
  readerAntdTheme, readerPopupStyle, readerThemeVars,
} from '@/components/Reader/readerTheme';

const clock = (s: number) => {
  if (!isFinite(s)) return '--:--';
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};

const POS_KEY = 'fanqie.miniPlayerPos';
const PREVIEW_H_KEY = '{{SECRET_r8k2m4pq}}';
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

const readPreviewH = () => {
  try {
    const raw = localStorage.getItem(PREVIEW_H_KEY);
    const v = raw ? Number(raw) : NaN;
    return Number.isFinite(v) ? Math.min(200, Math.max(72, Math.round(v))) : 120;
  } catch {
    return 120;
  }
};

const writePreviewH = (h: number) => {
  try {
    localStorage.setItem(PREVIEW_H_KEY, String(Math.round(h)));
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
    open, bookId, bookTitle, chapterId, chapterTitle, chapters, para, currentText,
    playing, loading, time, error, tones, toneKey, changeTone, toggle, step, close,
  } = useAudio();

  const toneGroups = ([['narrator', '真人主播'], ['tts', 'AI 朗读']] as const)
    .map(([kind, label]) => ({
      label,
      options: tones.filter((t) => t.kind === kind).map((t) => ({ value: t.key, label: t.title })),
    }))
    .filter((g) => g.options.length);

  const [pos, setPos] = useState<Point | null>(() => readPos());
  const [resizing, setResizing] = useState(false);
  const [previewH, setPreviewH] = useState<number>(() => readPreviewH());
  const dockRef = useRef<HTMLDivElement>(null);
  const posRef = useRef<Point | null>(pos);
  const hasCustomPosRef = useRef(!!pos);
  const previewHRef = useRef(previewH);
  const dragRef = useRef<DragState | null>(null);
  const cleanupDragRef = useRef<(() => void) | null>(null);
  const suppressClickRef = useRef(false);
  const aliveRef = useRef(true);

  useEffect(() => {
    posRef.current = pos;
    previewHRef.current = previewH;
  }, [pos, previewH]);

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
      height: previewHRef.current + rect.height + 6,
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

  const onGripPointerDown = (e: ReactPointerEvent<HTMLSpanElement>) => {
    e.stopPropagation();
    e.preventDefault();
    onPointerDown(e as ReactPointerEvent<HTMLDivElement>);
  };

  const onPreviewPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.preventDefault();
    if (e.button !== 0 || dragRef.current) return;
    const dock = dockRef.current;
    if (!dock) return;
    const dockRect = dock.getBoundingClientRect();
    const startH = previewHRef.current;
    const startY = e.clientY;
    const maxH = Math.max(72, Math.min(200, window.innerHeight - dockRect.top - 8));

    function cleanup() {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      try {
        if (dock?.hasPointerCapture(e.pointerId)) dock?.releasePointerCapture(e.pointerId);
      } catch { /* 指针已经释放 */ }
      if (cleanupDragRef.current === cleanup) cleanupDragRef.current = null;
      if (aliveRef.current) setResizing(false);
    }

    function finish() {
      writePreviewH(previewHRef.current);
      cleanup();
    }

    function move(ev: PointerEvent) {
      const next = Math.round(startH + (startY - ev.clientY));
      const clamped = Math.min(maxH, Math.max(72, next));
      previewHRef.current = clamped;
      setPreviewH(clamped);
      writePreviewH(clamped);
    }

    cleanupDragRef.current = cleanup;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    try { dock.setPointerCapture(e.pointerId); } catch { /* 指针已经释放 */ }
  };

  const [dragging, setDragging] = useState(false);

  if (!open) return null;
  // 正在这本书的正文页：阅读页里有完整听书条，不重复显示
  if (loc.pathname.startsWith(`/reader/${bookId}/`)) return null;

  const idx = chapters.findIndex((c) => c.id === chapterId);
  const pct = isFinite(time.total) && time.total > 0 ? (time.cur / time.total) * 100 : 0;
  const preview = currentText || chapterTitle || '正在准备朗读内容…';
  const previewKey = `${chapterId}:${para}:${preview}`;
  const inReader = loc.pathname.startsWith('/reader/');

  return (
    <ConfigProvider theme={antdReaderTheme}>
    <div
      ref={dockRef}
      className={`mini-dock${inReader ? ' in-reader' : ''}${dragging ? ' dragging' : ''}${resizing ? ' resizing' : ''}`}
      style={pos ? { left: pos.x, top: pos.y } : undefined}
      onPointerDown={onPointerDown}
    >
      <div
        className="mini-preview"
        key={previewKey}
        title={preview}
        style={{ height: previewH }}
        onPointerDown={onPreviewPointerDown}
      >
        <div className="mini-preview-label">正在朗读</div>
        <div className="mini-preview-text">{preview}</div>
        <span className="mini-resize" title="上下拖动调整预览高度" />
      </div>
      <div className="mini-player">
        <span className="mini-grip" title="拖动播放器" onPointerDown={onGripPointerDown}>
          <HolderOutlined />
        </span>
        <button className="mini-main" title="回到正文" onClick={() => nav(`/reader/${bookId}/${chapterId}`)}>
          <span className="mini-flag">最近在看</span>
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
          <Select
            size="small"
            variant="borderless"
            className="mini-tone"
            popupMatchSelectWidth={false}
            popupClassName="reader-select-popup"
            styles={{ popup: { root: popupStyle } }}
            value={toneKey || undefined}
            disabled={!tones.length}
            onChange={changeTone}
            options={toneGroups}
          />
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
    </ConfigProvider>
  );
}
