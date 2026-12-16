import type { AutoReadHandle } from './useAutoRead';

export default function AutoReadProgressBar({
  handle,
  active,
  pauseReasons = [],
}: {
  handle: AutoReadHandle;
  active: boolean;
  pauseReasons?: string[];
}) {
  return (
    <div
      ref={(node) => { handle.barRef.current = node; }}
      className={`reader-auto-progress${active ? ' active' : ''}`}
      role="progressbar"
      aria-label="自动阅读进度"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={0}
      data-testid="auto-read-progress"
      data-pause-reasons={pauseReasons.join(',')}
    >
      <span className="reader-auto-progress-track" aria-hidden>
        <i className="reader-auto-progress-fill" />
        <b className="reader-auto-progress-tip" />
      </span>
    </div>
  );
}
