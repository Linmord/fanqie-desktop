import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, ConfigProvider, Empty, Input, Spin, Tabs } from 'antd';
import {
  CaretRightFilled, CheckCircleFilled, CloseOutlined, LoadingOutlined, PauseOutlined,
  ReadOutlined, SearchOutlined, StepBackwardFilled, StepForwardFilled, UnorderedListOutlined,
} from '@ant-design/icons';
import type { ThemeConfig } from 'antd';
import type { ReaderThemeStyle } from '@/components/Reader/readerTheme';
import { AUDIO_RATES, useAudio } from '@/stores/audio';
import { audioJobKey, useAudioDownloads } from '@/stores/audioDownloads';
import { syncAudioCacheSet } from '@/services/audioLocal';
import * as api from '@/services/api';

const clock = (seconds: number) => {
  if (!Number.isFinite(seconds)) return '--:--';
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
};

export default function NarrationPanel({ open, onClose, themeVars, antdTheme }: {
  open: boolean;
  onClose: () => void;
  themeVars: ReaderThemeStyle;
  antdTheme: ThemeConfig;
}) {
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
  const changeRate = useAudio((s) => s.changeRate);
  const toggle = useAudio((s) => s.toggle);
  const step = useAudio((s) => s.step);
  const [tab, setTab] = useState('script');
  const [query, setQuery] = useState('');
  const [downloadedIds, setDownloadedIds] = useState<Set<string>>(() => new Set());
  const audioJob = useAudioDownloads((s) => s.jobs[audioJobKey(bookId, toneKey)]);
  const downloadMark = audioJob ? `${audioJob.state}:${audioJob.done}:${audioJob.failed}` : '';
  const activeRef = useRef<HTMLButtonElement>(null);
  const followingRef = useRef(true);
  const autoTextAttemptRef = useRef('');
  const [fullscreen, setFullscreen] = useState(true);

  useEffect(() => {
    if (open && toneKey.startsWith('abook:') && !episodes.length) void loadCatalog();
  }, [open, toneKey, episodes.length, loadCatalog]);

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
      });
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [open, bookId, bookTitle, toneKey, episodes, downloadMark, audioJob?.toneLabel]);

  useEffect(() => {
    if (!open || tab !== 'script' || !followingRef.current) return;
    activeRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [open, tab, activePara, currentItem]);

  useEffect(() => {
    if (!open) {
      autoTextAttemptRef.current = '';
      return;
    }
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
  }, [open, tab, currentItem, loadingText, script.length, textError, textPending, retryText]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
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
    followingRef.current = true;
    autoTextAttemptRef.current = '';
    void playEpisode(id);
    setTab('script');
  };

  const episodeAt = episodes.findIndex((episode) => episode.id === currentItem);
  const activeEpisode = episodeAt >= 0 ? episodeAt : currentIndex;
  const pct = Number.isFinite(time.total) && time.total > 0 ? (time.cur / time.total) * 100 : 0;

  if (!open) return null;

  return createPortal(
    <ConfigProvider theme={antdTheme} getPopupContainer={() => (document.querySelector('.narration-stage') as HTMLElement) || document.body}>
      <div
        className={`narration-stage${fullscreen ? ' fullscreen' : ''}`}
        style={themeVars}
        data-reader-theme={themeVars.themeName}
        role="dialog"
        aria-modal="true"
        aria-label="真人主播"
      >
        <div className="narration-panel">
          <div className="narration-panel-header">
            <button className="narration-panel-close" onClick={onClose} aria-label="关闭"><CloseOutlined /></button>
            <strong>真人主播</strong>
            {currentIndex >= 0 && <small>当前第 {currentIndex + 1} 集</small>}
            <button
              className="narration-panel-fullscreen"
              onClick={() => setFullscreen((value) => !value)}
              aria-label={fullscreen ? '退出全屏' : '全屏'}
            >
              {fullscreen ? '退出全屏' : '全屏'}
            </button>
          </div>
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
                {loadingText && !script.length && (
                  <div className="narration-state"><Spin size="small" /> 正在加载主播口播稿…</div>
                )}
                {textError && !script.length && (
                  <div className="narration-state">
                    <span>{textError}</span>
                    <Button size="small" onClick={retryText}>重试</Button>
                  </div>
                )}
                {(textPending || (!loadingText && !textError && !script.length)) && (
                  <div className="narration-state">
                    <span>本集文稿正在制作中，请耐心等待；不影响音频收听</span>
                    <Button size="small" onClick={retryText}>重新检查</Button>
                  </div>
                )}
                {!!script.length && (
                  <div
                    className="narration-script"
                    onWheel={() => { followingRef.current = false; }}
                    onPointerDown={() => { followingRef.current = false; }}
                  >
                    {script.map((para) => {
                      const active = para.index === activePara;
                      return (
                        <button
                          key={`${para.index}:${para.idx}`}
                          ref={active ? activeRef : undefined}
                          className={`narration-para${active ? ' active' : ''}`}
                          onClick={() => {
                            followingRef.current = true;
                            seekPara(para.index);
                          }}
                        >
                          {para.text}
                        </button>
                      );
                    })}
                  </div>
                )}
                {!!script.length && <div className="narration-script-hint">点击任意段落跳转；滚动后停止自动跟随</div>}
              </div>
            ),
          },
        ]}
      />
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
          </div>
        </div>
        </div>
      </div>
    </ConfigProvider>,
    document.body,
  );
}
