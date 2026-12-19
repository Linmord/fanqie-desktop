import { useEffect, useMemo, useRef, useState } from 'react';
import { ConfigProvider, Popover, Select, Tooltip } from 'antd';
import {
  CaretRightFilled, ClockCircleOutlined, LoadingOutlined, PauseOutlined, ReadOutlined,
  StepBackwardFilled, StepForwardFilled,
} from '@ant-design/icons';
import { AUDIO_RATES, useAudio } from '@/stores/audio';
import { useReader } from '@/stores/reader';
import { useTheme } from '@/stores/theme';
import ProgressBar from '@/components/ProgressBar';
import NarrationPanel from '@/components/NarrationPanel';
import AudioVolumeControl from '@/components/AudioVolumeControl';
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
    loading, playing, time, error, prep, toggle, step, changeTone, changeRate,
    sleepTimer, fallbackFrom,
    narrationEpisodes, narrationIndex, narrationItemId,
  } = useAudio();
  const [sleepOpen, setSleepOpen] = useState(false);
  const [toneOpen, setToneOpen] = useState(false);
  const [rateOpen, setRateOpen] = useState(false);
  const [volumeOpen, setVolumeOpen] = useState(false);
  const [narrationOpen, setNarrationOpen] = useState(false);
  const [hover, setHover] = useState(false);
  const holdChange = useRef(onHoldChange);

  useEffect(() => {
    holdChange.current = onHoldChange;
  }, [onHoldChange]);

  useEffect(() => {
    onHoldChange?.(hover || toneOpen || rateOpen || volumeOpen || sleepOpen || narrationOpen);
  }, [hover, toneOpen, rateOpen, volumeOpen, sleepOpen, narrationOpen, onHoldChange]);

  useEffect(() => () => holdChange.current?.(false), []);

  // 从听书榜/书架进正文并自动起播后，若起的是真人主播，阅读页负责把口播稿面板弹出来
  useEffect(() => {
    const openNarration = () => setNarrationOpen(true);
    window.addEventListener('fq:open-narration', openNarration);
    return () => window.removeEventListener('fq:open-narration', openNarration);
  }, []);

  const sleepLabel = (() => {
    if (!sleepTimer) return '定时';
    return sleepTimer.mode === 'chapters' ? `${sleepTimer.n} 章后` : `${sleepTimer.n} 分钟后`;
  })();
  const sleepActive = (mode: 'chapters' | 'minutes', n: number) =>
    sleepTimer?.mode === mode && sleepTimer.n === n;

  const idx = chapters.findIndex((c) => c.id === chapterId);
  const narratorMode = toneKey.startsWith('abook:');
  const episodeIdx = narrationEpisodes.findIndex((ep) => ep.id === narrationItemId);
  const atEpisode = episodeIdx >= 0 ? episodeIdx : narrationIndex;
  const prevDisabled = narratorMode ? atEpisode <= 0 : idx <= 0;
  const nextDisabled = narratorMode
    ? atEpisode < 0 || atEpisode >= narrationEpisodes.length - 1
    : idx < 0 || idx >= chapters.length - 1;
  const selectedTone = tones.find((tone) => tone.key === toneKey);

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
      className={`audio-bar${hidden ? ' bar-hidden' : ''}${narrationOpen ? ' narration-covered' : ''}`}
      aria-hidden={narrationOpen || undefined}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <div className="audio-transport" role="group" aria-label="播放控制">
        <button className="audio-btn" title={narratorMode ? '上一集' : '上一章'} disabled={prevDisabled} onClick={() => step(-1)}>
          <StepBackwardFilled />
        </button>
        <button className="audio-btn audio-play" title={playing ? '暂停' : '播放'} onClick={toggle} disabled={!tones.length}>
          {loading ? <LoadingOutlined /> : playing ? <PauseOutlined /> : <CaretRightFilled />}
        </button>
        <button className="audio-btn" title={narratorMode ? '下一集' : '下一章'} disabled={nextDisabled} onClick={() => step(1)}>
          <StepForwardFilled />
        </button>
      </div>
      <div className="audio-info">
        <div className="audio-title" title={chapterTitle}>{chapterTitle}</div>
        <div className={`audio-sub${error ? ' error' : ''}`}>
          {error || (loading ? (isNaN(time.total) ? prepLabel : '缓冲中…') : `${clock(time.cur)} / ${clock(time.total)}`)}
        </div>
      </div>
      <div className="audio-controls">
        {narratorMode && (
          <Tooltip title="主播分集与字幕" placement="top">
            <button
              className={`audio-btn audio-narration-trigger${narrationOpen ? ' active' : ''}`}
              aria-label="主播分集与字幕"
              onClick={() => setNarrationOpen(true)}
            >
              <ReadOutlined />
            </button>
          </Tooltip>
        )}
        {!!tones.length && (
          <div className="audio-tone-control" title={selectedTone?.title || '音色'}>
            <Select
              size="small"
              variant="borderless"
              className="audio-select audio-tone-select"
              aria-label={`音色：${selectedTone?.title || '未选择'}`}
              popupMatchSelectWidth={280}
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
          </div>
        )}
        <Select
          size="small"
          variant="borderless"
          className="audio-select audio-rate-select"
          aria-label={`播放速度 ${rate} 倍`}
          popupMatchSelectWidth={88}
          popupClassName="reader-select-popup"
          styles={{ popup: { root: popupStyle } }}
          value={rate}
          onChange={changeRate}
          onOpenChange={setRateOpen}
          options={AUDIO_RATES.map((r) => ({ value: r, label: `${r}x` }))}
        />
        <AudioVolumeControl onOpenChange={setVolumeOpen} />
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
                className={sleepActive('chapters', 3) ? ' active' : ''}
                onClick={() => { useAudio.getState().setSleepTimer({ mode: 'chapters', n: 3 }); setSleepOpen(false); }}
              >
                3 章后
              </button>
              <button
                className={sleepActive('minutes', 30) ? ' active' : ''}
                onClick={() => { useAudio.getState().setSleepTimer({ mode: 'minutes', n: 30 }); setSleepOpen(false); }}
              >
                30 分钟后
              </button>
              <div className="audio-sleep-custom">
                <button className={sleepActive('chapters', 1) ? ' active' : ''} onClick={() => { useAudio.getState().setSleepTimer({ mode: 'chapters', n: 1 }); setSleepOpen(false); }}>1 章</button>
                <button className={sleepActive('chapters', 5) ? ' active' : ''} onClick={() => { useAudio.getState().setSleepTimer({ mode: 'chapters', n: 5 }); setSleepOpen(false); }}>5 章</button>
                <button className={sleepActive('chapters', 10) ? ' active' : ''} onClick={() => { useAudio.getState().setSleepTimer({ mode: 'chapters', n: 10 }); setSleepOpen(false); }}>10 章</button>
                <button className={sleepActive('chapters', 20) ? ' active' : ''} onClick={() => { useAudio.getState().setSleepTimer({ mode: 'chapters', n: 20 }); setSleepOpen(false); }}>20 章</button>
              </div>
              <div className="audio-sleep-custom">
                <button className={sleepActive('minutes', 10) ? ' active' : ''} onClick={() => { useAudio.getState().setSleepTimer({ mode: 'minutes', n: 10 }); setSleepOpen(false); }}>10 分</button>
                <button className={sleepActive('minutes', 60) ? ' active' : ''} onClick={() => { useAudio.getState().setSleepTimer({ mode: 'minutes', n: 60 }); setSleepOpen(false); }}>60 分</button>
                <button className={sleepActive('minutes', 90) ? ' active' : ''} onClick={() => { useAudio.getState().setSleepTimer({ mode: 'minutes', n: 90 }); setSleepOpen(false); }}>90 分</button>
                <button className={sleepActive('minutes', 120) ? ' active' : ''} onClick={() => { useAudio.getState().setSleepTimer({ mode: 'minutes', n: 120 }); setSleepOpen(false); }}>120 分</button>
              </div>
            </div>
          )}
        >
          <Tooltip title={sleepTimer ? sleepLabel : '定时关闭'} placement="top" mouseEnterDelay={0.45}>
            <button
              className={`audio-btn audio-sleep-trigger${sleepTimer ? ' active' : ''}`}
              aria-label={sleepTimer ? `定时关闭：${sleepLabel}` : '定时关闭'}
              title={sleepTimer ? sleepLabel : '定时关闭'}
            >
              <ClockCircleOutlined />
              {sleepTimer && <span className="audio-sleep-dot" aria-hidden />}
            </button>
          </Tooltip>
        </Popover>
      </div>
      {loading && !error && <ProgressBar className="audio-load-progress" value={prepValue} />}
      <NarrationPanel open={narrationOpen} onClose={() => setNarrationOpen(false)} themeVars={themeVars} antdTheme={antdReaderTheme} />
    </div>
  );

  return <ConfigProvider theme={antdReaderTheme}>{bar}</ConfigProvider>;
}
