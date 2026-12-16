import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Drawer, Empty, Input, Spin, Tabs } from 'antd';
import { CheckCircleFilled, ReadOutlined, SearchOutlined, UnorderedListOutlined } from '@ant-design/icons';
import { useAudio } from '@/stores/audio';
import { audioJobKey, useAudioDownloads } from '@/stores/audioDownloads';
import { syncAudioCacheSet } from '@/services/audioLocal';
import * as api from '@/services/api';

export default function NarrationPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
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
  const [tab, setTab] = useState('episodes');
  const [query, setQuery] = useState('');
  const [downloadedIds, setDownloadedIds] = useState<Set<string>>(() => new Set());
  const audioJob = useAudioDownloads((s) => s.jobs[audioJobKey(bookId, toneKey)]);
  const downloadMark = audioJob ? `${audioJob.state}:${audioJob.done}:${audioJob.failed}` : '';
  const activeRef = useRef<HTMLButtonElement>(null);
  const followingRef = useRef(true);
  const autoTextAttemptRef = useRef('');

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
    activeRef.current?.scrollIntoView({ block: 'nearest' });
  }, [open, tab, activePara]);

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

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={Math.min(430, window.innerWidth - 24)}
      placement="right"
      className="narration-drawer"
      title={(
        <div className="narration-drawer-title">
          <span>真人主播</span>
          {currentIndex >= 0 && <small>当前第 {currentIndex + 1} 集</small>}
        </div>
      )}
    >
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
    </Drawer>
  );
}
