import { useEffect, useMemo, useRef, useState } from 'react';
import { ConfigProvider, Popover, Select } from 'antd';
import {
  CaretRightFilled, ClockCircleOutlined, CloseOutlined, LoadingOutlined, PauseOutlined,
  StepBackwardFilled, StepForwardFilled,
} from '@ant-design/icons';
import { AUDIO_RATES, useAudio } from '@/stores/audio';
import { useReader } from '@/stores/reader';
import { useTheme } from '@/stores/theme';
import ProgressBar from '@/components/ProgressBar';
import { readerAntdTheme, readerPopupStyle, readerThemeVars } from './readerTheme';

const clock = (s: number) => {
  if (!isFinite(s)) return '--:--';
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};

/** 阅读页的听书条：只负责显示和控制，音频元素与状态在全局 store 里，离开正文也不停 */
export default function AudioBar({ hidden, onHoldChange }: { hidden?: boolean; onHoldChange?: (hold: boolean) => void }) {
  const readerTheme = useReader((s) => s.settings.theme);
  const appDark = useTheme((s) => s.dark);
  const themeVars = useMemo(() => readerThemeVars(readerTheme, appDark), [readerTheme, appDark]);
  const antdReaderTheme = useMemo(() => readerAntdTheme(themeVars), [themeVars]);
  const popupStyle = useMemo(() => readerPopupStyle(themeVars), [themeVars]);
  const {
    chapters, chapterId, chapterTitle, tones, toneKey, rate,
    loading, playing, time, error, prep, toggle, step, changeTone, changeRate, close,
    sleepTimer, fallbackFrom,
  } = useAudio();
  const [sleepOpen, setSleepOpen] = useState(false);
  const [toneOpen, setToneOpen] = useState(false);
  const [rateOpen, setRateOpen] = useState(false);
  const [hover, setHover] = useState(false);
  const holdChange = useRef(onHoldChange);

  useEffect(() => {
    holdChange.current = onHoldChange;
  }, [onHoldChange]);

  useEffect(() => {
    onHoldChange?.(hover || toneOpen || rateOpen || sleepOpen);
  }, [hover, toneOpen, rateOpen, sleepOpen, onHoldChange]);

  useEffect(() => () => holdChange.current?.(false), []);

  const sleepLabel = (() => {
    if (!sleepTimer) return '定时';
    return sleepTimer.mode === 'chapters' ? `${sleepTimer.n} 章后` : `${sleepTimer.n} 分钟后`;
  })();

  const idx = chapters.findIndex((c) => c.id === chapterId);

  const toneGroups = ([['narrator', '真人主播'], ['tts', 'AI 朗读']] as const)
    .map(([kind, label]) => ({
      label,
      title: label,
      options: tones.filter((t) => t.kind === kind).map((t) => ({
        value: t.key,
        label: t.key === fallbackFrom ? `重试主播 · ${t.title}` : t.title,
      })),
    }))
    .filter((g) => g.options.length);
  const toneDesc = Object.fromEntries(tones.map((t) => [t.key, t.description]));

  const prepLabel = (() => {
    if (!prep) return '正在准备音频…';
    const pct = prep.percent >= 0 ? ` ${prep.percent}%` : '…';
    if (prep.stage === 'decrypt') return `正在解密音频${pct}`;
    if (prep.stage === 'transcode') return '正在转码音频…';
    if (prep.stage === 'done') return '马上开始…';
    return `正在下载音频${pct}`;
  })();
  const prepValue = loading && isNaN(time.total) && prep && prep.percent >= 0 ? prep.percent / 100 : undefined;

  const bar = (
    <div
      className={`audio-bar${hidden ? ' bar-hidden' : ''}`}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <button className="audio-btn" title="上一章" disabled={idx <= 0} onClick={() => step(-1)}>
        <StepBackwardFilled />
      </button>
      <button className="audio-btn audio-play" title={playing ? '暂停' : '播放'} onClick={toggle} disabled={!tones.length}>
        {loading ? <LoadingOutlined /> : playing ? <PauseOutlined /> : <CaretRightFilled />}
      </button>
      <button className="audio-btn" title="下一章" disabled={idx < 0 || idx >= chapters.length - 1} onClick={() => step(1)}>
        <StepForwardFilled />
      </button>
      <div className="audio-info">
        <div className="audio-title">{chapterTitle}</div>
        <div className={`audio-sub${error ? ' error' : ''}`}>
          {error || (loading ? (isNaN(time.total) ? prepLabel : '缓冲中…') : `${clock(time.cur)} / ${clock(time.total)}`)}
        </div>
      </div>
      {!!tones.length && (
        <Select
          size="small"
          variant="borderless"
          className="audio-select"
          popupMatchSelectWidth={false}
          popupClassName="reader-select-popup"
          styles={{ popup: { root: popupStyle } }}
          value={toneKey}
          onChange={changeTone}
          onOpenChange={setToneOpen}
          options={toneGroups}
          optionRender={(o) => (
            <div className="audio-tone-option">
              <span>{o.label}</span>
              {toneDesc[o.value as string] && <span className="audio-tone-desc">{toneDesc[o.value as string]}</span>}
            </div>
          )}
        />
      )}
      <Select
        size="small"
        variant="borderless"
        className="audio-select"
        popupMatchSelectWidth={false}
        popupClassName="reader-select-popup"
        styles={{ popup: { root: popupStyle } }}
        value={rate}
        onChange={changeRate}
        onOpenChange={setRateOpen}
        options={AUDIO_RATES.map((r) => ({ value: r, label: `${r}x` }))}
      />
      <button className="audio-btn" title="关闭听书" onClick={close}>
        <CloseOutlined />
      </button>
      <Popover
        open={sleepOpen}
        onOpenChange={setSleepOpen}
        trigger="click"
        placement="topRight"
        getPopupContainer={() => document.body}
        styles={{ body: popupStyle }}
        content={(
          <div className="audio-sleep">
            <button
              className={!sleepTimer ? ' active' : ''}
              onClick={() => { useAudio.getState().setSleepTimer(null); setSleepOpen(false); }}
            >
              关闭
            </button>
            <button
              className={sleepTimer?.mode === 'chapters' ? ' active' : ''}
              onClick={() => { useAudio.getState().setSleepTimer({ mode: 'chapters', n: 3 }); setSleepOpen(false); }}
            >
              3 章后
            </button>
            <button
              className={sleepTimer?.mode === 'minutes' ? ' active' : ''}
              onClick={() => { useAudio.getState().setSleepTimer({ mode: 'minutes', n: 30 }); setSleepOpen(false); }}
            >
              30 分钟后
            </button>
            <div className="audio-sleep-custom">
              <button onClick={() => { useAudio.getState().setSleepTimer({ mode: 'chapters', n: 1 }); setSleepOpen(false); }}>1 章</button>
              <button onClick={() => { useAudio.getState().setSleepTimer({ mode: 'chapters', n: 5 }); setSleepOpen(false); }}>5 章</button>
              <button onClick={() => { useAudio.getState().setSleepTimer({ mode: 'chapters', n: 10 }); setSleepOpen(false); }}>10 章</button>
              <button onClick={() => { useAudio.getState().setSleepTimer({ mode: 'chapters', n: 20 }); setSleepOpen(false); }}>20 章</button>
            </div>
            <div className="audio-sleep-custom">
              <button onClick={() => { useAudio.getState().setSleepTimer({ mode: 'minutes', n: 10 }); setSleepOpen(false); }}>10 分</button>
              <button onClick={() => { useAudio.getState().setSleepTimer({ mode: 'minutes', n: 60 }); setSleepOpen(false); }}>60 分</button>
              <button onClick={() => { useAudio.getState().setSleepTimer({ mode: 'minutes', n: 90 }); setSleepOpen(false); }}>90 分</button>
              <button onClick={() => { useAudio.getState().setSleepTimer({ mode: 'minutes', n: 120 }); setSleepOpen(false); }}>120 分</button>
            </div>
          </div>
        )}
      >
        <button className="audio-btn" title="定时关闭">
          <ClockCircleOutlined />
          <span className="audio-sleep-label">{sleepLabel}</span>
        </button>
      </Popover>
      {loading && !error && <ProgressBar value={prepValue} />}
    </div>
  );

  return <ConfigProvider theme={antdReaderTheme}>{bar}</ConfigProvider>;
}
