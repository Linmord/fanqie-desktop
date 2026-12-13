import { createElement, useCallback, useEffect, useRef, useState } from 'react';
import { useReader } from '@/stores/reader';
import { READER_ZOOM } from './options';

const SAVE_DELAY_MS = 400;
const HINT_DURATION_MS = 1200;

const clampZoom = (value: number) =>
  Math.round(Math.min(READER_ZOOM.max, Math.max(READER_ZOOM.min, value)) * 100) / 100;

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable]:not([contenteditable="false"])'));
}

export function useReaderZoom() {
  const savedZoom = useReader((s) => s.settings.readerZoom);
  const updateSettings = useReader((s) => s.updateSettings);
  const [zoom, setZoom] = useState(() => clampZoom(savedZoom));
  const [hint, setHint] = useState<number | null>(null);

  const zoomRef = useRef(zoom);
  const pendingRef = useRef<number | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const hintTimerRef = useRef<number | null>(null);
  const updateSettingsRef = useRef(updateSettings);
  updateSettingsRef.current = updateSettings;

  const showHint = useCallback((value: number) => {
    setHint(Math.round(value * 100));
    if (hintTimerRef.current !== null) window.clearTimeout(hintTimerRef.current);
    hintTimerRef.current = window.setTimeout(() => {
      hintTimerRef.current = null;
      setHint(null);
    }, HINT_DURATION_MS);
  }, []);

  const commit = useCallback((next: number) => {
    const value = clampZoom(next);
    zoomRef.current = value;
    setZoom(value);
    pendingRef.current = value;

    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      const pending = pendingRef.current;
      pendingRef.current = null;
      if (pending !== null) void updateSettingsRef.current({ readerZoom: pending });
    }, SAVE_DELAY_MS);

    showHint(value);
  }, [showHint]);

  const bump = useCallback((delta: number) => {
    commit(zoomRef.current + delta);
  }, [commit]);

  const reset = useCallback(() => {
    commit(READER_ZOOM.fallback);
  }, [commit]);

  // 面板直接 updateSettings 时，把本地缩放同步过来；若外部值盖住了尚未落盘的缩放，以外部为准
  useEffect(() => {
    const value = clampZoom(savedZoom);
    if (pendingRef.current !== null && Math.abs(pendingRef.current - value) > 0.001) {
      pendingRef.current = null;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    }
    zoomRef.current = value;
    setZoom(value);
  }, [savedZoom]);

  useEffect(() => {
    const onWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey) || isEditableTarget(event.target)) return;
      event.preventDefault();
      if (event.deltaY === 0) return;
      bump(event.deltaY > 0 ? -READER_ZOOM.step : READER_ZOOM.step);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || isEditableTarget(event.target)) return;
      if (event.key === '=' || event.key === '+') {
        event.preventDefault();
        bump(READER_ZOOM.step);
      } else if (event.key === '-') {
        event.preventDefault();
        bump(-READER_ZOOM.step);
      } else if (event.key === '0') {
        event.preventDefault();
        reset();
      }
    };

    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [bump, reset]);

  // 离开阅读器时把还在 debounce 里的缩放落盘
  useEffect(() => () => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (hintTimerRef.current !== null) {
      window.clearTimeout(hintTimerRef.current);
      hintTimerRef.current = null;
    }
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (pending !== null) void updateSettingsRef.current({ readerZoom: pending });
  }, []);

  return { zoom, hint, bump, reset };
}

export function ZoomHint({ value }: { value: number | null }) {
  return value === null ? null : createElement('div', { className: 'reader-zoom-hint' }, `${value}%`);
}
