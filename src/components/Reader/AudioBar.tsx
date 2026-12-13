import { useMemo } from 'react';
import { ConfigProvider, Select } from 'antd';
import {
  CaretRightFilled, CloseOutlined, LoadingOutlined, PauseOutlined, StepBackwardFilled, StepForwardFilled,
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
export default function AudioBar({ hidden }: { hidden?: boolean }) {
  const readerTheme = useReader((s) => s.settings.theme);
  const appDark = useTheme((s) => s.dark);
  const themeVars = useMemo(() => readerThemeVars(readerTheme, appDark), [readerTheme, appDark]);
  const antdReaderTheme = useMemo(() => readerAntdTheme(themeVars), [themeVars]);
  const popupStyle = useMemo(() => readerPopupStyle(themeVars), [themeVars]);
  const {
    chapters, chapterId, chapterTitle, tones, toneKey, rate,
    loading, playing, time, error, prep, toggle, step, changeTone, changeRate, close,
  } = useAudio();

  const idx = chapters.findIndex((c) => c.id === chapterId);

  const toneGroups = ([['narrator', '真人主播'], ['tts', 'AI 朗读']] as const)
    .map(([kind, label]) => ({
      label,
      title: label,
      options: tones.filter((t) => t.kind === kind).map((t) => ({ value: t.key, label: t.title })),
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
    <div className={`audio-bar${hidden ? ' bar-hidden' : ''}`}>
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
        options={AUDIO_RATES.map((r) => ({ value: r, label: `${r}x` }))}
      />
      <button className="audio-btn" title="关闭听书" onClick={close}>
        <CloseOutlined />
      </button>
      {loading && !error && <ProgressBar value={prepValue} />}
    </div>
  );

  return <ConfigProvider theme={antdReaderTheme}>{bar}</ConfigProvider>;
}
