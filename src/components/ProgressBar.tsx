/**
 * 全站统一的细进度条。
 *
 * value 传 0~1 是确定进度；不传就是不确定进度（一条来回滑动的光条），
 * 用于「不知道还要多久、但要让用户知道在动」的场景（打开章节、准备听书音频）。
 */
export default function ProgressBar({
  value,
  className,
  tone,
}: {
  /** 0~1；不传表示不确定进度 */
  value?: number;
  className?: string;
  /** sweep 用在深色/图片背景上更明显 */
  tone?: 'sweep';
}) {
  const pct = value === undefined ? undefined : Math.min(1, Math.max(0, value)) * 100;
  return (
    <div className={'progress-track' + (className ? ' ' + className : '') + (tone === 'sweep' ? ' progress-sweep' : '')}>
      <div
        className={pct === undefined ? 'progress-fill indeterminate' : 'progress-fill'}
        style={pct === undefined ? undefined : { width: pct + '%' }}
      />
    </div>
  );
}
