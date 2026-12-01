import { PauseOutlined, CaretRightOutlined } from '@ant-design/icons';
import { useReader } from '@/stores/reader';
import AutoSpeedSlider from './AutoSpeedSlider';

/**
 * 漫画自动阅读的底部浮条：开关 + 速度滑杆。
 * 手动滑动会暂停自动阅读，暂停后停在这条上，点一下继续。
 */
export default function AutoBar({ running, hidden, onToggle }: {
  running: boolean;
  /** 漫画里用户不动鼠标时整块浮层一起淡出，别一直压在画面上 */
  hidden?: boolean;
  onToggle: () => void;
}) {
  const { settings, updateSettings } = useReader();
  return (
    <div className={`auto-bar${hidden ? ' hidden' : ''}`}>
      <button className={`auto-bar-btn${running ? ' running' : ''}`} onClick={onToggle} title={running ? '暂停自动阅读' : '继续自动阅读'}>
        {running ? <PauseOutlined /> : <CaretRightOutlined />}
      </button>
      <span className="auto-bar-label">自动</span>
      <AutoSpeedSlider
        compact
        value={settings.autoReadMs}
        onChange={(autoReadMs) => updateSettings({ autoReadMs })}
      />
    </div>
  );
}
