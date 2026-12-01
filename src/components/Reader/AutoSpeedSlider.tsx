import { Slider } from 'antd';
import { AUTO_READ } from './options';

/**
 * 自动阅读速度：滑杆给的是「每步停留多久」，往右越慢。
 * 只在设置面板里出现（漫画和小说各一行），底部导航只放播放/暂停按钮。
 */
export default function AutoSpeedSlider({ value, onChange }: {
  value: number;
  onChange: (ms: number) => void;
}) {
  return (
    <div className="auto-speed">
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
