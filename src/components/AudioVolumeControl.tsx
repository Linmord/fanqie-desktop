import { useEffect, useState } from 'react';
import { Popover, Slider } from 'antd';
import { usePlayerVolume } from '@/stores/playerVolume';

function VolumeLevelIcon({ level }: { level: 'muted' | 'low' | 'mid' | 'high' }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      aria-hidden
      data-volume-level={level}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 9.2h3.2L12 5.5v13l-4.8-3.7H4z" fill="currentColor" stroke="none" />
      {level === 'muted' ? (
        <path d="M16.2 9.4l4.6 5.2m0-5.2l-4.6 5.2" />
      ) : (
        <>
          <path d="M15.2 9.3c1.25 1.5 1.25 3.9 0 5.4" />
          {(level === 'mid' || level === 'high') && <path d="M18.1 7.1c2.45 2.8 2.45 7 0 9.8" />}
          {level === 'high' && <path d="M20.8 5.1c3.2 4 3.2 9.8 0 13.8" />}
        </>
      )}
    </svg>
  );
}

export default function AudioVolumeControl({
  placement = 'top',
  className = '',
  onOpenChange,
  getPopupContainer,
}: {
  placement?: 'top' | 'topRight' | 'bottom' | 'bottomRight';
  className?: string;
  onOpenChange?: (open: boolean) => void;
  getPopupContainer?: (triggerNode: HTMLElement) => HTMLElement;
}) {
  const volume = usePlayerVolume((s) => s.volume);
  const muted = usePlayerVolume((s) => s.muted);
  const setPercent = usePlayerVolume((s) => s.setPercent);
  const toggleMute = usePlayerVolume((s) => s.toggleMute);
  const [open, setOpen] = useState(false);
  const percent = muted ? 0 : Math.round(volume * 100);
  const level = muted ? 'muted' : percent < 34 ? 'low' : percent < 67 ? 'mid' : 'high';

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      onOpenChange?.(false);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onOpenChange]);

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };

  return (
    <span
      className={`audio-volume-control${className ? ` ${className}` : ''}`}
      data-audio-volume-control
      onPointerDown={(event) => event.stopPropagation()}
    >
      <Popover
        trigger="click"
        placement={placement}
        getPopupContainer={getPopupContainer}
        open={open}
        onOpenChange={handleOpenChange}
        rootClassName="audio-volume-popover"
        content={(
          <div className="audio-volume-pop" data-audio-volume-pop>
            <div className="audio-volume-head">
              <div className="audio-volume-readout">
                <span className="audio-volume-percent" data-audio-volume-value>{percent}%</span>
                <span className="audio-volume-state" data-audio-volume-state>
                  {muted ? '已静音' : `音量 ${percent}%`}
                </span>
              </div>
              <button type="button" className="audio-volume-text-btn" onClick={toggleMute}>
                {muted ? '取消静音' : '静音'}
              </button>
            </div>
            <Slider
              min={0}
              max={100}
              step={1}
              value={percent}
              aria-label="音量滑块"
              onChange={(value) => setPercent(Number(value))}
              tooltip={{ formatter: (value) => `${value ?? 0}%` }}
            />
            <div className="audio-volume-hint">
              {muted ? '已静音；拖动滑块或点击取消静音即可恢复' : '拖动滑块调节播放音量'}
            </div>
          </div>
        )}
      >
        <button
          type="button"
          className={`audio-btn audio-volume-trigger${open ? ' active' : ''}`}
          title={muted ? '已静音（点击调节音量）' : `音量 ${percent}%（点击调节）`}
          aria-label={muted ? '已静音' : `音量 ${percent}%`}
          aria-expanded={open}
          data-volume-level={level}
          data-volume-percent={percent}
          data-audio-volume-trigger
        >
          <VolumeLevelIcon level={level} />
        </button>
      </Popover>
    </span>
  );
}
