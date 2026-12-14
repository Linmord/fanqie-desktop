import { useMemo, useRef, useState } from 'react';
import { ConfigProvider, Popover, Select } from 'antd';
import {
  CaretRightFilled, ClockCircleOutlined, CloseOutlined, DownloadOutlined, LoadingOutlined, PauseOutlined,
  StepBackwardFilled, StepForwardFilled,
} from '@ant-design/icons';
import { AUDIO_RATES, useAudio } from '@/stores/audio';
import * as api from '@/services/api';
import { useReader } from '@/stores/reader';
import { useTheme } from '@/stores/theme';
import ProgressBar from '@/components/ProgressBar';
import { rememberAudioDownload } from '@/services/audioLocal';
import { toastError, toastInfo, toastOk } from '@/utils/toast';
import { readerAntdTheme, readerPopupStyle, readerThemeVars } from './readerTheme';

const clock = (s: number) => {
  if (!isFinite(s)) return '--:--';
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};

/** 等服务端把某一章音频准备好；缓存命中时 /audio-progress 会直接返回 done。 */
const waitAudioReady = async (itemId: string, tone: string, cancelled: () => boolean) => {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (cancelled()) return false;
    try {
      const r = await fetch(
        `/audio-progress?item=${encodeURIComponent(itemId)}&tone=${encodeURIComponent(tone)}`,
      );
      if (r.ok) {
        const p = (await r.json()) as { stage?: string; percent?: number };
        if (p.stage === 'error') return false;
        if (p.stage === 'done' || (typeof p.percent === 'number' && p.percent >= 100)) return true;
      }
    } catch { /* 进度拿不到就继续等 */ }
    await new Promise((resolve) => setTimeout(resolve, 600));
  }
  return false;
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
    sleepTimer,
  } = useAudio();
  const [sleepOpen, setSleepOpen] = useState(false);
  const [offlineJob, setOfflineJob] = useState<{ done: number; total: number; failed: number; running: boolean } | null>(null);
  const offlineCancel = useRef(false);

  const sleepLabel = (() => {
    if (!sleepTimer) return '定时';
    return sleepTimer.mode === 'chapters' ? `${sleepTimer.n} 章后` : `${sleepTimer.n} 分钟后`;
  })();

  const idx = chapters.findIndex((c) => c.id === chapterId);

  const download = async (wholeBook = false) => {
    if (!api.canOffline || !chapters.length) return;
    if (offlineJob?.running) {
      offlineCancel.current = true;
      return;
    }
    if (!toneKey || toneKey.startsWith('abook:')) {
      toastInfo('真人主播音色暂不支持离线，请先切到 AI 朗读');
      return;
    }
    const start = wholeBook ? 0 : Math.max(0, idx);
    const queue = chapters.slice(start);
    if (!queue.length) {
      toastInfo('当前章之后没有可下载章节');
      return;
    }
    offlineCancel.current = false;
    const owner = useAudio.getState();
    const downloadBookId = owner.bookId;
    const downloadBookTitle = owner.bookTitle;
    setOfflineJob({ done: 0, total: queue.length, failed: 0, running: true });
    let done = 0;
    let failed = 0;
    for (const ch of queue) {
      if (offlineCancel.current) break;
      try {
        await api.audioPlayInfo(ch.id, Number(toneKey));
        if (await waitAudioReady(ch.id, toneKey, () => offlineCancel.current)) {
          rememberAudioDownload({
            bookId: downloadBookId,
            bookTitle: downloadBookTitle,
            chapterId: ch.id,
            chapterTitle: ch.title,
            chapterIndex: chapters.findIndex((c) => c.id === ch.id),
            chapters: chapters.length,
          });
        } else {
          failed += 1;
        }
      } catch {
        failed += 1;
      }
      done += 1;
      setOfflineJob({ done, total: queue.length, failed, running: true });
    }
    const stopped = offlineCancel.current;
    setOfflineJob({ done, total: queue.length, failed, running: false });
    if (stopped) toastInfo(`已停止：完成 ${done - failed} 章，失败 ${failed} 章`);
    else if (failed) toastError(`离线完成 ${done - failed} 章，${failed} 章失败`);
    else toastOk(`已离线 ${done} 章音频`);
  };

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
      {api.canOffline && (
        <button
          className="audio-btn"
          title={offlineJob?.running
            ? `正在离线 ${offlineJob.done}/${offlineJob.total} 章，点击停止`
            : '离线下载：从当前章到全书末（Shift+点击从第一章开始）'}
          onClick={(e) => download(e.shiftKey)}
        >
          {offlineJob?.running ? <LoadingOutlined /> : <DownloadOutlined />}
          {offlineJob?.running && (
            <span className="audio-sleep-label">{offlineJob.done}/{offlineJob.total}</span>
          )}
        </button>
      )}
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
