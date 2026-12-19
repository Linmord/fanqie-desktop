import { Spin } from 'antd';

/**
 * 全站统一的「正在同步 / 正在加载」提示：小转圈 + 一行字。
 *
 * 这就是「开源与关于」里检查更新那段动画（antd Spin size="small" + 12px 次要色文字），
 * 抽出来给同步书架、同步历史、离线下载、检查更新共用，免得每处各写一套。
 *
 * 用法：
 *   <InlineLoading text="正在同步阅读历史" extra="71 / 509" />
 *   <InlineLoading text="正在检查更新…" inline />
 *
 * inline 用于塞进按钮或一段文字里（不占整行、无背景）；
 * 否则渲染成一条两端对齐的浅色横条（左转圈右进度）。
 */
export default function InlineLoading({
  text,
  extra,
  hint,
  inline = false,
  className,
}: {
  text: string;
  extra?: string;
  /** 右侧的补充说明（只在横条形态下显示） */
  hint?: string;
  /** true = 只渲染转圈和文字，不套横条背景 */
  inline?: boolean;
  className?: string;
}) {
  const core = (
    <>
      <Spin size="small" className="inline-loading-spin" />
      {text && <span className="loading-text">{text}</span>}
      {extra && <span className="loading-extra">{extra}</span>}
    </>
  );
  if (inline) {
    return <span className={'inline-loading' + (className ? ' ' + className : '')}>{core}</span>;
  }
  return (
    <div className={'loading-bar' + (className ? ' ' + className : '')}>
      <span className="inline-loading">{core}</span>
      {hint && <span className="loading-hint">{hint}</span>}
    </div>
  );
}
