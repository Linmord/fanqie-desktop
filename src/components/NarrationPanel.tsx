import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation } from 'react-router-dom';
import { Button, ConfigProvider, Empty, Input, Popover, Spin, Tabs } from 'antd';
import {
  CaretRightFilled, CheckCircleFilled, ClockCircleOutlined, CloseOutlined, LoadingOutlined,
  PauseOutlined, ReadOutlined, SearchOutlined, StepBackwardFilled,
  StepForwardFilled, TeamOutlined, UnorderedListOutlined,
} from '@ant-design/icons';
import type { ThemeConfig } from 'antd';
import type { ReaderThemeStyle } from '@/components/Reader/readerTheme';
import { fontStackOf } from '@/components/Reader/options';
import { ZoomHint, useReaderZoom } from '@/components/Reader/useReaderZoom';
import AudioVolumeControl from '@/components/AudioVolumeControl';
import { AUDIO_RATES, useAudio } from '@/stores/audio';
import { audioJobKey, useAudioDownloads } from '@/stores/audioDownloads';
import { useFonts } from '@/stores/fonts';
import { useReader } from '@/stores/reader';
import { syncAudioCacheSet } from '@/services/audioLocal';
import { canTurnReaderPage, turnReaderPage } from '@/services/readerPageTurn';
import * as api from '@/services/api';

const clock = (seconds: number) => {
  if (!Number.isFinite(seconds)) return '--:--';
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
};

export default function NarrationPanel({
  open, starting = false, title, allowBackgroundInteraction = false, onClose, themeVars, antdTheme,
}: {
  open: boolean;
  starting?: boolean;
  title?: string;
  allowBackgroundInteraction?: boolean;
  onClose: () => void;
  themeVars: ReaderThemeStyle;
  antdTheme: ThemeConfig;
}) {
  const loc = useLocation();
  const episodes = useAudio((s) => s.narrationEpisodes);
  const currentItem = useAudio((s) => s.narrationItemId);
  const currentIndex = useAudio((s) => s.narrationIndex);
  const script = useAudio((s) => s.narrationScript);
  const activePara = useAudio((s) => s.narrationScriptPara);
  const loadingText = useAudio((s) => s.narrationTextLoading);
  const textError = useAudio((s) => s.narrationTextError);
  const textPending = useAudio((s) => s.narrationTextPending);
  const toneKey = useAudio((s) => s.toneKey);
  const bookId = useAudio((s) => s.bookId);
  const bookTitle = useAudio((s) => s.bookTitle);
  const playEpisode = useAudio((s) => s.playEpisode);
  const seekPara = useAudio((s) => s.seekNarrationPara);
  const loadCatalog = useAudio((s) => s.loadNarrationCatalog);
  const retryText = useAudio((s) => s.retryNarrationText);
  const playing = useAudio((s) => s.playing);
  const loading = useAudio((s) => s.loading);
  const time = useAudio((s) => s.time);
  const rate = useAudio((s) => s.rate);
  const tones = useAudio((s) => s.tones);
  const bookMode = useAudio((s) => s.bookMode);
  const chapterTitle = useAudio((s) => s.chapterTitle);
  // 纯 AI 书，或混合书里当前选的是 AI 音色，都不显示主播分集/口播稿
  const isAiMode = bookMode === 'ai' || (bookMode !== 'unknown' && !toneKey.startsWith('abook:'));
  const changeRate = useAudio((s) => s.changeRate);
  const changeTone = useAudio((s) => s.changeTone);
  const toggle = useAudio((s) => s.toggle);
  const step = useAudio((s) => s.step);
  const sleepTimer = useAudio((s) => s.sleepTimer);
  const readerFont = useReader((s) => s.settings.fontFamily);
  const fontsReady = useFonts((s) => s.ready);
  const fontStack = fontStackOf(readerFont, fontsReady);
  const { zoom: readerZoom, hint: zoomHint } = useReaderZoom(
    'reader',
    open && !loc.pathname.startsWith('/reader/'),
  );
  const narrationZoom = Number.isFinite(readerZoom) && readerZoom > 0 ? readerZoom : 1;
  const [tab, setTab] = useState('script');
  const [query, setQuery] = useState('');
  const [downloadedIds, setDownloadedIds] = useState<Set<string>>(() => new Set());
  const audioJob = useAudioDownloads((s) => s.jobs[audioJobKey(bookId, toneKey)]);
  const downloadMark = audioJob ? `${audioJob.state}:${audioJob.done}:${audioJob.failed}` : '';
  const activeRef = useRef<HTMLButtonElement>(null);
  const autoTextAttemptRef = useRef('');
  const followTimerRef = useRef(0);
  const [fullscreen, setFullscreen] = useState(true);
  const [followPaused, setFollowPaused] = useState(false);

  useEffect(() => {
    void useFonts.getState().ensure(readerFont);
  }, [readerFont]);

  useEffect(() => {
    if (open && !isAiMode && toneKey.startsWith('abook:') && !episodes.length) void loadCatalog();
  }, [open, isAiMode, toneKey, episodes.length, loadCatalog]);

  useEffect(() => {
    const abookId = toneKey.startsWith('abook:') ? toneKey.slice(6) : '';
    if (!open || !abookId || !episodes.length || !api.canAudioCache) return;
    let alive = true;
    const ids = episodes.map((episode) => episode.id);
    void api.audioCacheStats(bookId, ids, '0', 'episodes').then((stats) => {
      if (!alive) return;
      const exists = stats.items.filter((item) => item.exists).map((item) => item.chapterId);
      setDownloadedIds(new Set(exists));
      syncAudioCacheSet({
        bookId,
        chapterIds: exists,
        scope: 'episodes',
        cacheKey: abookId,
        toneKey,
        toneLabel: audioJob?.toneLabel,
        bookTitle,
        episodeTotal: episodes.length,
      });
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [open, bookId, bookTitle, toneKey, episodes, downloadMark, audioJob?.toneLabel]);

  useEffect(() => {
    if (!open || tab !== 'script' || followPaused) return;
    activeRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [open, tab, activePara, currentItem, followPaused]);

  useEffect(() => {
    if (open && tab === 'script') return;
    window.clearTimeout(followTimerRef.current);
    followTimerRef.current = 0;
    setFollowPaused(false);
  }, [open, tab]);

  useEffect(() => () => {
    window.clearTimeout(followTimerRef.current);
  }, []);

  useEffect(() => {
    if (!open) {
      autoTextAttemptRef.current = '';
      return;
    }
    if (isAiMode) return;
    if (loadingText) {
      if (currentItem) autoTextAttemptRef.current = currentItem;
      return;
    }
    if (
      tab !== 'script' || !currentItem || script.length || textError || textPending
      || autoTextAttemptRef.current === currentItem
    ) return;
    autoTextAttemptRef.current = currentItem;
    retryText();
  }, [open, isAiMode, tab, currentItem, loadingText, script.length, textError, textPending, retryText]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target?.closest?.('input, textarea, select, [contenteditable="true"], [role="slider"]')) return;
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
      const audio = useAudio.getState();
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        if (!audio.narrationScript.length) return;
        event.preventDefault();
        const list = audio.narrationScript;
        let pos = list.findIndex((item) => item.index === audio.narrationScriptPara);
        if (pos < 0) pos = list.findIndex((item) => item.idx === audio.narrationScriptPara);
        if (pos < 0) pos = event.key === 'ArrowDown' ? -1 : list.length;
        const nextPos = Math.max(0, Math.min(list.length - 1, pos + (event.key === 'ArrowDown' ? 1 : -1)));
        const paragraph = list[nextPos];
        if (paragraph) audio.seekNarrationPara(paragraph.index);
        return;
      }
      const dir = event.key === 'ArrowRight' ? 1 : -1;
      if (turnReaderPage(audio.bookId, dir)) {
        event.preventDefault();
        return;
      }
      if (!Number.isFinite(audio.time.total) || audio.time.total <= 0) return;
      event.preventDefault();
      audio.seek(Math.min(audio.time.total, Math.max(0, audio.time.cur + dir * 10)));
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLocaleLowerCase();
    if (!keyword) return episodes;
    return episodes.filter((ep) => ep.title.toLocaleLowerCase().includes(keyword));
  }, [episodes, query]);

  const chooseEpisode = (id: string) => {
    autoTextAttemptRef.current = '';
    void playEpisode(id);
    setTab('script');
  };

  const stopFollowForWheel = () => {
    window.clearTimeout(followTimerRef.current);
    followTimerRef.current = 0;
    setFollowPaused(true);
  };

  const resumeFollowLater = () => {
    if (!followPaused) return;
    window.clearTimeout(followTimerRef.current);
    followTimerRef.current = window.setTimeout(() => {
      followTimerRef.current = 0;
      setFollowPaused(false);
    }, 3000);
  };

  const episodeAt = episodes.findIndex((episode) => episode.id === currentItem);
  const activeEpisode = episodeAt >= 0 ? episodeAt : currentIndex;
  const activeEpisodeTitle = episodes[activeEpisode]?.title
    || (currentIndex >= 0 ? `当前第 ${currentIndex + 1} 集` : '')
    || (isAiMode ? chapterTitle : '');
  const headerTitle = title || bookTitle || (isAiMode ? 'AI 朗读' : '真人主播');
  const pct = Number.isFinite(time.total) && time.total > 0 ? (time.cur / time.total) * 100 : 0;
  const narratorTones = tones.filter((tone) => tone.kind === 'narrator');
  const toneChoices = isAiMode ? tones.filter((tone) => tone.kind === 'tts') : narratorTones;
  const sleepActive = (mode: 'chapters' | 'minutes', n: number) =>
    sleepTimer?.mode === mode && sleepTimer.n === n;
  const sleepLabel = sleepTimer
    ? (sleepTimer.mode === 'chapters' ? `${sleepTimer.n} 章后` : `${sleepTimer.n} 分钟后`)
    : '定时停播';

  if (!open) return null;

  return createPortal(
    <ConfigProvider theme={antdTheme} getPopupContainer={() => (document.querySelector('.narration-stage') as HTMLElement) || document.body}>
      <div
        className={`narration-stage${fullscreen ? ' fullscreen' : ''}${allowBackgroundInteraction ? ' split-interactive' : ''}`}
        style={{
          ...themeVars,
          ['--narration-font' as string]: fontStack,
          ['--narration-zoom' as string]: narrationZoom,
        }}
        data-reader-theme={themeVars.themeName}
        role="dialog"
        aria-modal="true"
        aria-label={isAiMode ? 'AI 朗读' : '真人主播'}
      >
        <div className="narration-panel">
          <div className="narration-panel-header">
            <button className="narration-panel-close" onClick={onClose} aria-label="关闭"><CloseOutlined /></button>
            <strong>{headerTitle}</strong>
            {activeEpisodeTitle && <small>{activeEpisodeTitle}</small>}
            <div className="narration-header-actions">
              <button
                className="narration-panel-fullscreen"
                onClick={() => setFullscreen((value) => !value)}
                aria-label={fullscreen ? '退出全屏' : '全屏'}
              >
                {fullscreen ? '退出全屏' : '全屏'}
              </button>
            </div>
          </div>
      {isAiMode ? (
        <div className="narration-ai-note">
          <ReadOutlined />
          <p>本书是 AI 音色朗读，没有真人主播口播稿与分集目录。</p>
        </div>
      ) : (
      <Tabs
        activeKey={tab}
        onChange={setTab}
        items={[
          {
            key: 'episodes',
            label: <span><UnorderedListOutlined /> 分集目录</span>,
            children: (
              <div className="narration-episodes">
                <Input
                  allowClear
                  size="small"
                  prefix={<SearchOutlined />}
                  placeholder="搜索分集标题"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <div className="narration-episode-list">
                  {!episodes.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="正在获取有声目录…" />}
                  {episodes.length && !filtered.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有匹配的分集" />}
                  {filtered.map((ep) => (
                    <button
                      key={ep.id}
                      className={`narration-episode${ep.id === currentItem ? ' active' : ''}`}
                      onClick={() => chooseEpisode(ep.id)}
                    >
                      <span className="narration-episode-index">{String(ep.index + 1).padStart(3, '0')}</span>
                      <span className="narration-episode-title">{ep.title}</span>
                      <span className="narration-episode-state">
                        {downloadedIds.has(ep.id) && (
                          <CheckCircleFilled className="narration-episode-downloaded" title="已下载，可离线播放" />
                        )}
                        {ep.id === currentItem && <span className="narration-episode-playing">播放中</span>}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ),
          },
          {
            key: 'script',
            label: <span><ReadOutlined /> 本集字幕</span>,
            children: (
              <div className="narration-script-wrap">
                {(loadingText || starting) && !script.length && (
                  <div className="narration-state">
                    <Spin size="small" /> {starting ? '正在打开真人主播…' : '正在加载主播口播稿…'}
                  </div>
                )}
                {textError && !script.length && (
                  <div className="narration-state">
                    <span>{textError}</span>
                    <Button size="small" onClick={retryText}>重试</Button>
                  </div>
                )}
                {!starting && (textPending || (!loadingText && !textError && !script.length)) && (
                  <div className="narration-state">
                    <span>本集文稿正在制作中，请耐心等待；不影响音频收听</span>
                    <Button size="small" onClick={retryText}>重新检查</Button>
                  </div>
                )}
                {!!script.length && (
                  <div
                    className="narration-script"
                    onWheel={(event) => {
                      if (event.deltaY !== 0) stopFollowForWheel();
                    }}
                    onMouseLeave={resumeFollowLater}
                  >
                    {script.map((para) => {
                      const active = para.index === activePara;
                      return (
                        <button
                          key={`${para.index}:${para.idx}`}
                          ref={active ? activeRef : undefined}
                          className={`narration-para${active ? ' active' : ''}`}
                          onClick={() => seekPara(para.index)}
                        >
                          {para.text}
                        </button>
                      );
                    })}
                  </div>
                )}
                {!!script.length && (
                  <div className="narration-script-hint">
                    {followPaused
                      ? '已暂停跟随，鼠标离开字幕 3 秒后恢复'
                      : canTurnReaderPage(bookId)
                        ? '点击任意段落跳转；上下切段，左右翻页'
                        : '点击任意段落跳转；上下切段，左右快退/快进 10 秒'}
                  </div>
                )}
              </div>
            ),
          },
        ]}
      />
      )}
        <div className="narration-player-bar">
          <div className="narration-player-line">
            <span>{clock(time.cur)}</span>
            <span
              className="narration-player-progress"
              title={`${clock(time.cur)} / ${clock(time.total)}`}
              role="slider"
              aria-label="播放进度"
              aria-valuemin={0}
              aria-valuemax={Number.isFinite(time.total) && time.total > 0 ? 100 : 0}
              aria-valuenow={pct}
              tabIndex={0}
              onClick={(event) => {
                if (!Number.isFinite(time.total) || time.total <= 0) return;
                const rect = event.currentTarget.getBoundingClientRect();
                const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
                useAudio.getState().seek(ratio * time.total);
              }}
              onKeyDown={(event) => {
                if (!Number.isFinite(time.total) || time.total <= 0) return;
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                event.preventDefault();
                const next = Math.min(100, Math.max(0, pct + (event.key === 'ArrowRight' ? 5 : -5)));
                useAudio.getState().seek((next / 100) * time.total);
              }}
            >
              <i style={{ width: `${pct}%` }} />
            </span>
            <span>{clock(time.total)}</span>
          </div>
          <div className="narration-player-actions">
            <Popover
              trigger="click"
              placement="top"
              content={(
                <div className="mini-tone-list">
                  {toneChoices.length ? toneChoices.map((tone) => (
                    <button
                      key={tone.key}
                      className={`mini-tone-item${tone.key === toneKey ? ' active' : ''}`}
                      onClick={() => changeTone(tone.key)}
                    >
                      {tone.title}
                    </button>
                  )) : (
                    <div className="mini-tone-item">{isAiMode ? '暂无 AI 音色' : '暂无真人主播音色'}</div>
                  )}
                </div>
              )}
            >
              <button className="audio-btn" title="音色选择" aria-label="音色选择">
                <TeamOutlined />
              </button>
            </Popover>
            <AudioVolumeControl placement="top" />
            <button
              className="audio-btn"
              title="上一集"
              disabled={activeEpisode <= 0}
              onClick={() => step(-1)}
            >
              <StepBackwardFilled />
            </button>
            <button
              className="audio-btn audio-play"
              title={playing ? '暂停' : '播放'}
              onClick={toggle}
            >
              {loading ? <LoadingOutlined /> : playing ? <PauseOutlined /> : <CaretRightFilled />}
            </button>
            <button
              className="audio-btn"
              title="下一集"
              disabled={activeEpisode < 0 || activeEpisode >= episodes.length - 1}
              onClick={() => step(1)}
            >
              <StepForwardFilled />
            </button>
            <button
              className="audio-btn narration-rate"
              title={`倍速 ${rate}x`}
              onClick={() => {
                const index = AUDIO_RATES.indexOf(rate);
                changeRate(AUDIO_RATES[(index + 1) % AUDIO_RATES.length]);
              }}
            >
              {rate}x
            </button>
            <Popover
              trigger="click"
              placement="top"
              content={(
                <div className="audio-sleep">
                  <button
                    className={!sleepTimer ? ' active' : ''}
                    onClick={() => useAudio.getState().setSleepTimer(null)}
                  >
                    关闭
                  </button>
                  <button
                    className={sleepActive('chapters', 3) ? ' active' : ''}
                    onClick={() => useAudio.getState().setSleepTimer({ mode: 'chapters', n: 3 })}
                  >
                    3 章后
                  </button>
                  <button
                    className={sleepActive('minutes', 30) ? ' active' : ''}
                    onClick={() => useAudio.getState().setSleepTimer({ mode: 'minutes', n: 30 })}
                  >
                    30 分钟后
                  </button>
                  <div className="audio-sleep-custom">
                    <button className={sleepActive('chapters', 1) ? ' active' : ''} onClick={() => useAudio.getState().setSleepTimer({ mode: 'chapters', n: 1 })}>1 章</button>
                    <button className={sleepActive('chapters', 5) ? ' active' : ''} onClick={() => useAudio.getState().setSleepTimer({ mode: 'chapters', n: 5 })}>5 章</button>
                    <button className={sleepActive('chapters', 10) ? ' active' : ''} onClick={() => useAudio.getState().setSleepTimer({ mode: 'chapters', n: 10 })}>10 章</button>
                    <button className={sleepActive('chapters', 20) ? ' active' : ''} onClick={() => useAudio.getState().setSleepTimer({ mode: 'chapters', n: 20 })}>20 章</button>
                  </div>
                  <div className="audio-sleep-custom">
                    <button className={sleepActive('minutes', 10) ? ' active' : ''} onClick={() => useAudio.getState().setSleepTimer({ mode: 'minutes', n: 10 })}>10 分</button>
                    <button className={sleepActive('minutes', 60) ? ' active' : ''} onClick={() => useAudio.getState().setSleepTimer({ mode: 'minutes', n: 60 })}>60 分</button>
                    <button className={sleepActive('minutes', 90) ? ' active' : ''} onClick={() => useAudio.getState().setSleepTimer({ mode: 'minutes', n: 90 })}>90 分</button>
                    <button className={sleepActive('minutes', 120) ? ' active' : ''} onClick={() => useAudio.getState().setSleepTimer({ mode: 'minutes', n: 120 })}>120 分</button>
                  </div>
                </div>
              )}
            >
              <button
                className={`audio-btn audio-sleep-trigger${sleepTimer ? ' active' : ''}`}
                title={sleepTimer ? sleepLabel : '定时停播'}
                aria-label={sleepTimer ? `定时停播：${sleepLabel}` : '定时停播'}
              >
                <ClockCircleOutlined />
                {sleepTimer && <span className="audio-sleep-dot" aria-hidden />}
              </button>
            </Popover>
          </div>
        </div>
        </div>
        <ZoomHint value={zoomHint} />
      </div>
    </ConfigProvider>,
    document.body,
  );
}
