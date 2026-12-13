import { useMemo } from 'react';
import { ConfigProvider, Slider } from 'antd';
import { useReader } from '@/stores/reader';
import { useTheme } from '@/stores/theme';
import { AUTO_READ } from './options';
import { readerAntdTheme, readerThemeVars } from './readerTheme';

/**
 * 自动阅读速度：滑杆给的是「每步停留多久」，往右越慢。
 * 只在设置面板里出现（漫画和小说各一行），底部导航只放播放/暂停按钮。
 */
export default function AutoSpeedSlider({ value, onChange }: {
  value: number;
  onChange: (ms: number) => void;
}) {
  const readerTheme = useReader((s) => s.settings.theme);
  const appDark = useTheme((s) => s.dark);
  const themeVars = useMemo(() => readerThemeVars(readerTheme, appDark), [readerTheme, appDark]);
  const antdReaderTheme = useMemo(() => readerAntdTheme(themeVars), [themeVars]);

  const slider = (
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

  return <ConfigProvider theme={antdReaderTheme}>{slider}</ConfigProvider>;
}
