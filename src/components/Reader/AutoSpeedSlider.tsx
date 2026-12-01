import { Slider } from 'antd';
import { AUTO_READ } from './options';

/**
 * 自动阅读速度：滑杆给的是「每步停留多久」，往右越慢。
 * 设置面板和底部浮条共用这一个组件，compact 时省掉标签只留滑杆和秒数。
 */
export default function AutoSpeedSlider({ value, onChange, compact }: {
  value: number;
  onChange: (ms: number) => void;
  compact?: boolean;
}) {
  return (
    <div className={`auto-speed${compact ? ' compact' : ''}`}>
      <Slider
        className="auto-speed-slider"
        min={AUTO_READ.min}
        max={AUTO_READ.max}
        step={AUTO_READ.step}
        value={value}
        reverse
        tooltip={{ open: false }}
        onChange={(v) => onChange(v as number)}
      />
      <span className="auto-speed-value">{(value / 1000).toFixed(1)} 秒</span>
    </div>
  );
}
