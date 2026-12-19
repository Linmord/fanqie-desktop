import { useCallback, useEffect, useMemo, useState } from 'react';
import { ConfigProvider, Drawer, Select } from 'antd';
import {
  AudioOutlined, BookOutlined, CaretRightOutlined, CloudDownloadOutlined, DeleteOutlined,
} from '@ant-design/icons';
import type { AudioTone, Chapter, ComicQuality, NarrationEpisode, OfflineItem } from '@/types';
import type { AudioCacheStats } from '@/services/audioLocal';
import { syncAudioCacheSet, syncAudioDownloads } from '@/services/audioLocal';
import * as api from '@/services/api';
import InlineLoading from '@/components/InlineLoading';
import { useReader } from '@/stores/reader';
import { peekCatalog } from '@/services/catalog';
import { savedToneForBook, useAudio } from '@/stores/audio';
import {
  audioJobKey, isAudioJobActive, useAudioDownloads,
} from '@/stores/audioDownloads';
import { isOfflineJobActive, useOfflineDownloads } from '@/stores/offlineDownloads';
import {
  COMIC_QUALITY_OPTIONS, normalizeComicQuality, readComicDownloadQuality, writeComicDownloadQuality,
} from '@/services/downloadPrefs';
import { taskSpeedText } from '@/services/downloadMetrics';
import { useTheme } from '@/stores/theme';
import { toastError, toastInfo, toastOk } from '@/utils/toast';
import { readerAntdTheme, readerPopupStyle, readerThemeVars } from './readerTheme';

interface Props {
  open: boolean;
  onClose: () => void;
  bookId: string;
  bookTitle: string;
  cover?: string;
  comic?: boolean;
  comicLayout?: 'all' | 'vertical';
  chapters: Chapter[];
  /** 正文缓存进度变化后通知外面刷新目录里的勾 */
  onCachedChange: () => void;
}

const RANGE_OPTIONS = 50;

const formatBytes = (bytes: number) => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

/**
 * 正文页的离线缓存面板：正文/漫画与听书音频分开管理。
 * 听书缓存以服务端逐章 stat 的文件为准，不再用“曾经播放过”冒充已离线。
 */
export default function OfflineCachePanel({
  open, onClose, bookId, bookTitle, cover, comic, comicLayout, chapters, onCachedChange,
}: Props) {
  const readerTheme = useReader((s) => s.settings.theme);
  const readerCurrentId = useReader((s) => (s.bookId === bookId ? s.currentId : ''));
  const appDark = useTheme((s) => s.dark);
  const themeVars = useMemo(() => readerThemeVars(readerTheme, appDark), [readerTheme, appDark]);
  const antdReaderTheme = useMemo(() => readerAntdTheme(themeVars), [themeVars]);
  const popupStyle = useMemo(() => readerPopupStyle(themeVars), [themeVars]);

  const audioBookId = useAudio((s) => s.bookId);
  const audioEditionId = useAudio((s) => s.audioBookId);
  const audioChapterId = useAudio((s) => s.chapterId);
  const narrationItemId = useAudio((s) => s.narrationItemId);
  const audioToneKey = useAudio((s) => s.toneKey);
  const liveTones = useAudio((s) => s.tones);
  const liveBook = peekCatalog(bookId)?.book;

  const [offline, setOffline] = useState<OfflineItem | null>(null);
  const offlineJob = useOfflineDownloads((s) => s.jobs[bookId]);
  const startOfflineJob = useOfflineDownloads((s) => s.start);
  const cancelOfflineJob = useOfflineDownloads((s) => s.cancel);
  const resumeOfflineJob = useOfflineDownloads((s) => s.resume);
  const removeOfflineJob = useOfflineDownloads((s) => s.remove);
  const offlineBusy = isOfflineJobActive(offlineJob);
  const isComic = !!comic || !!comicLayout || !!liveBook?.comic || !!offline?.comic || !!offlineJob?.comic;
  const [from, setFrom] = useState<string>('');
  const [to, setTo] = useState<string>('');
  const [starting, setStarting] = useState(false);
  const [comicQuality, setComicQuality] = useState<ComicQuality>(() => readComicDownloadQuality());

  const [audioTones, setAudioTones] = useState<AudioTone[]>([]);
  const [narrationEpisodes, setNarrationEpisodes] = useState<NarrationEpisode[]>([]);
  const [downloadTone, setDownloadTone] = useState('');
  const [audioFrom, setAudioFrom] = useState('');
  const [audioTo, setAudioTo] = useState('');
  const [audioStats, setAudioStats] = useState<AudioCacheStats | null>(null);
  const [audioError, setAudioError] = useState('');
  const [audioLoading, setAudioLoading] = useState(false);
  const audioJob = useAudioDownloads((s) => s.jobs[audioJobKey(bookId, downloadTone)]);
  const startAudioJob = useAudioDownloads((s) => s.start);
  const stopAudioJob = useAudioDownloads((s) => s.stop);
  const resumeAudioJob = useAudioDownloads((s) => s.resume);
  const audioBusy = isAudioJobActive(audioJob);
  const chapterIds = useMemo(() => chapters.map((c) => c.id), [chapters]);
  const narratorAbookId = downloadTone.startsWith('abook:') ? downloadTone.slice(6) : '';
  const episodeMode = !!narratorAbookId;
  const audioRangeItems = useMemo(() => episodeMode
    ? narrationEpisodes.map((episode) => ({
      id: episode.id,
      title: episode.title,
      index: episode.index,
    }))
    : chapters.map((chapter, index) => ({ id: chapter.id, title: chapter.title, index })),
  [episodeMode, narrationEpisodes, chapters]);
  const audioRangeIds = useMemo(() => audioRangeItems.map((item) => item.id), [audioRangeItems]);
  const audioStatsTone = episodeMode ? '0' : downloadTone;

  const refresh = useCallback(() => {
    api.offlineStatus(bookId).then(setOffline).catch(() => undefined);
  }, [bookId]);

  const refreshAudioStats = useCallback(async (toneId = downloadTone) => {
    const ids = episodeMode ? audioRangeIds : chapterIds;
    const statsTone = episodeMode ? '0' : toneId;
    if (!bookId || !toneId || !ids.length || !api.canAudioCache) {
      setAudioStats(null);
      return;
    }
    setAudioLoading(true);
    try {
      const stats = await api.audioCacheStats(bookId, ids, statsTone, episodeMode ? 'episodes' : 'chapters');
      setAudioStats(stats);
      const exists = stats.items.filter((it) => it.exists).map((it) => it.chapterId);
      if (episodeMode && narratorAbookId) {
        syncAudioCacheSet({
          bookId,
          chapterIds: exists,
          scope: 'episodes',
          cacheKey: narratorAbookId,
          toneKey: downloadTone,
          toneLabel: audioTones.find((tone) => tone.key === downloadTone)?.title,
          book: liveBook,
          episodeTotal: narrationEpisodes.length,
        });
      } else {
        syncAudioDownloads(
          bookId,
          stats.items.filter((it) => it.exists).map((it) => it.chapterId),
          downloadTone,
        );
      }
      setAudioError('');
    } catch (err) {
      setAudioError(err instanceof Error ? err.message : '读取听书缓存失败');
    } finally {
      setAudioLoading(false);
    }
  }, [bookId, chapterIds, audioRangeIds, downloadTone, episodeMode, narratorAbookId, audioTones, liveBook]);

  // 打开时读一次当前状态；默认选中全书前 RANGE_OPTIONS 章
  useEffect(() => {
    if (!open) return;
    refresh();
    void useOfflineDownloads.getState().sync();
    setFrom((v) => v || chapters[0]?.id || '');
    setTo((v) => v || chapters[Math.min(chapters.length, RANGE_OPTIONS) - 1]?.id || '');
  }, [open, refresh, chapters]);

  useEffect(() => {
    if (offlineJob?.comic) setComicQuality(normalizeComicQuality(offlineJob.comicQuality));
  }, [offlineJob?.comic, offlineJob?.comicQuality]);

  useEffect(() => {
    if (!open || !bookId) return;
    const live = audioBookId === bookId && liveTones.length ? liveTones : null;
    if (live) {
      setAudioTones(live);
      return;
    }
    let dropped = false;
    setAudioLoading(true);
    api.audioTones(bookId)
      .then((list) => {
        if (!dropped) setAudioTones(list);
      })
      .catch((err) => {
        if (!dropped) setAudioError(err instanceof Error ? err.message : '读取音色失败');
      })
      .finally(() => {
        if (!dropped) setAudioLoading(false);
      });
    return () => {
      dropped = true;
    };
  }, [open, bookId, audioBookId, audioEditionId, liveTones]);

  useEffect(() => {
    if (!open || !episodeMode || !narratorAbookId) {
      setNarrationEpisodes([]);
      return;
    }
    let dropped = false;
    setAudioLoading(true);
    setAudioError('');
    api.narrationCatalog(narratorAbookId)
      .then((list) => {
        if (!dropped) setNarrationEpisodes(list);
      })
      .catch((err) => {
        if (!dropped) {
          setNarrationEpisodes([]);
          setAudioError(err instanceof Error ? err.message : '读取主播分集失败');
        }
      })
      .finally(() => {
        if (!dropped) setAudioLoading(false);
      });
    return () => {
      dropped = true;
    };
  }, [open, episodeMode, narratorAbookId]);

  useEffect(() => {
    if (!audioTones.length) {
      setDownloadTone('');
      return;
    }
    setDownloadTone((prev) => {
      if (prev && audioTones.some((tone) => tone.key === prev)) return prev;
      const current = audioBookId === bookId
        ? audioTones.find((tone) => tone.key === audioToneKey)
        : undefined;
      const saved = audioTones.find((tone) => tone.key === savedToneForBook(bookId));
      return current?.key || saved?.key || audioTones[0].key;
    });
  }, [audioTones, audioBookId, bookId, audioToneKey]);

  useEffect(() => {
    if (!open || !downloadTone) return;
    void refreshAudioStats(downloadTone);
  }, [open, downloadTone, refreshAudioStats]);

  // 听书下载跑在全局 store 里，面板只按进度刷新「已缓存 N/M 章」。
  const audioState = audioJob?.state || '';
  const audioRefreshMark = audioState === 'downloading' && audioJob
    ? Math.floor(audioJob.done / 10)
    : 0;
  useEffect(() => {
    if (!open || !audioState || audioState === 'queued') return;
    void refreshAudioStats(downloadTone);
  }, [open, audioState, audioRefreshMark, downloadTone, refreshAudioStats]);

  const start = useCallback(async () => {
    if (!bookId) return;
    setStarting(true);
    try {
      await startOfflineJob({
        bookId,
        title: bookTitle,
        from,
        to,
        cover: cover || '',
        comic: isComic,
        comicLayout: comicLayout || liveBook?.comicLayout,
        comicQuality: isComic ? comicQuality : undefined,
      });
      refresh();
    } finally {
      setStarting(false);
    }
  }, [
    bookId, bookTitle, from, to, cover, comicLayout, isComic, comicQuality,
    liveBook?.comicLayout, startOfflineJob, refresh,
  ]);

  const cancel = useCallback(() => {
    void cancelOfflineJob(bookId).then(refresh);
  }, [bookId, cancelOfflineJob, refresh]);

  const resume = useCallback(() => {
    void resumeOfflineJob(bookId);
  }, [bookId, resumeOfflineJob]);

  const remove = useCallback(async () => {
    await removeOfflineJob(bookId);
    if (!useOfflineDownloads.getState().jobs[bookId]) {
      setOffline(null);
      onCachedChange();
    }
  }, [bookId, removeOfflineJob, onCachedChange]);

  // 正文缓存写盘后目录的勾要跟着变，下载完通知一次
  useEffect(() => {
    if (offlineJob?.state === 'done') {
      refresh();
      onCachedChange();
    }
  }, [offlineJob?.state, offlineJob?.cached, onCachedChange, refresh]);

  const offlineState = offlineJob
    ? (offlineJob.state === 'queued' ? 'downloading' : offlineJob.state)
    : (offline?.state || '');
  const displayComic = isComic || !!offline?.comic || !!offlineJob?.comic;
  const novelChapters = offlineJob?.chapters
    || offline?.chapters
    || offline?.total
    || chapters.length;
  const cached = offlineJob?.cached ?? offline?.cached ?? 0;
  const imageTotal = offlineJob?.images ?? offline?.images ?? 0;
  const imageDone = offlineJob?.imagesDone ?? offline?.imagesDone ?? 0;
  const offlineError = offlineJob?.state === 'error'
    ? offlineJob.error
    : (offline?.state === 'error' ? offline?.error || '' : '');
  const offlineRate = offlineBusy && offlineJob
    ? taskSpeedText(offlineJob.speedBps, offlineJob.etaSec)
    : '';
  const needsResume = offlineState === 'canceled'
    || offlineState === 'error';
  const canClear = !offlineBusy && (cached > 0 || imageDone > 0 || !!offline);
  const continueOffline = () => {
    if (offlineJob) resume();
    else void start();
  };
  const qualityLocked = offlineBusy || (!!offlineJob && (
    offlineJob.state !== 'done'
    || !!(displayComic && imageTotal > imageDone)
  ));
  const qualityValue = qualityLocked && offlineJob
    ? normalizeComicQuality(offlineJob.comicQuality)
    : comicQuality;

  const chapterOptions = useMemo(
    () => chapters.map((c, i) => ({ value: c.id, label: `${i + 1}. ${c.title}` })),
    [chapters],
  );
  const audioOptions = useMemo(
    () => audioRangeItems.map((item, i) => ({
      value: item.id,
      label: `${i + 1}. ${item.title}`,
    })),
    [audioRangeItems],
  );

  const currentAudioTone = audioBookId === bookId
    ? audioTones.find((tone) => tone.key === audioToneKey)
    : undefined;
  const currentAudioLabel = audioBookId === bookId
    ? currentAudioTone?.title || audioToneKey || '未选择'
    : '未开始听书';
  const downloadToneLabel = audioTones.find((tone) => tone.key === downloadTone)?.title || downloadTone;
  const audioCurrentIndex = (() => {
    const id = episodeMode
      ? narrationItemId
      : audioBookId === bookId && audioChapterId ? audioChapterId : readerCurrentId;
    const index = audioRangeItems.findIndex((item) => item.id === id);
    return index >= 0 ? index : 0;
  })();
  const audioStartIndex = (() => {
    if (!audioRangeItems.length) return 0;
    const index = audioRangeItems.findIndex((item) => item.id === audioFrom);
    return index >= 0 ? index : Math.min(audioCurrentIndex, audioRangeItems.length - 1);
  })();
  const audioEndIndex = (() => {
    if (!audioRangeItems.length) return -1;
    const index = audioRangeItems.findIndex((item) => item.id === audioTo);
    const end = index >= 0 ? index : Math.min(audioStartIndex + RANGE_OPTIONS - 1, audioRangeItems.length - 1);
    return Math.min(Math.max(end, audioStartIndex), audioRangeItems.length - 1);
  })();
  const audioStartId = audioRangeItems[audioStartIndex]?.id || '';
  const audioEndId = audioRangeItems[audioEndIndex]?.id || '';
  const audioRangeSize = audioEndIndex >= audioStartIndex
    ? audioEndIndex - audioStartIndex + 1
    : 0;

  const chooseAudioStart = (id: string) => {
    setAudioFrom(id);
    const index = audioRangeItems.findIndex((item) => item.id === id);
    if (index > audioEndIndex) setAudioTo(id);
  };

  const chooseAudioEnd = (id: string) => {
    setAudioTo(id);
    const index = audioRangeItems.findIndex((item) => item.id === id);
    if (index >= 0 && index < audioStartIndex) setAudioFrom(id);
  };

  const audioScopeKey = `${bookId}:${episodeMode ? narratorAbookId : 'chapters'}`;
  useEffect(() => {
    if (!audioRangeItems.length) return;
    setAudioFrom(audioRangeItems[0]?.id || '');
    setAudioTo(audioRangeItems[Math.min(audioRangeItems.length, RANGE_OPTIONS) - 1]?.id || '');
  }, [audioScopeKey, audioRangeItems.length]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (open) return;
    setAudioFrom('');
    setAudioTo('');
  }, [open]);

  const runAudioDownload = () => {
    if (!api.canAudioCache || !downloadTone || audioTones.length === 0) return;
    if (audioJob && isAudioJobActive(audioJob)) {
      stopAudioJob(audioJob.key);
      return;
    }
    const tone = audioTones.find((it) => it.key === downloadTone);
    if (!tone) return;
    const queue = audioRangeItems.slice(audioStartIndex, audioEndIndex + 1);
    if (!queue.length) {
      toastInfo(episodeMode ? '请选择要下载的分集范围' : '请选择要下载的章节范围');
      return;
    }
    startAudioJob({
      bookId,
      bookTitle,
      cover: cover || '',
      toneKey: downloadTone,
      toneLabel: tone.title,
      toneKind: tone.kind,
      abookId: episodeMode ? narratorAbookId : '',
      scope: episodeMode ? 'episodes' : 'chapters',
      chapters: queue.map((item) => ({
        id: item.id,
        title: item.title,
        index: item.index,
      })),
      chapterCount: audioRangeItems.length,
    });
  };

  const clearAudio = async () => {
    const ids = episodeMode ? audioRangeIds : chapterIds;
    if (!api.canAudioCache || !downloadTone || !ids.length) return;
    const keepItemId = audioBookId === bookId && audioToneKey === downloadTone
      ? (episodeMode ? narrationItemId : audioChapterId)
      : '';
    try {
      const result = await api.audioCacheClear(bookId, ids, audioStatsTone, keepItemId, episodeMode ? 'episodes' : 'chapters');
      toastOk(result.skipped.length
        ? `已清理 ${formatBytes(result.bytes)}；正在播放的章节已保留`
        : `已清理 ${formatBytes(result.bytes)} 听书音频`);
      await refreshAudioStats(downloadTone);
    } catch (err) {
      toastError(err, '清理听书缓存失败');
    }
  };

  const drawer = (
    <Drawer
      title="离线缓存"
      placement="right"
      width={400}
      open={open}
      onClose={onClose}
      maskClosable
      destroyOnClose={false}
      styles={{
        content: {
          ...themeVars,
          background: themeVars['--bg-primary'],
          color: themeVars['--text-primary'],
        },
        header: {
          background: themeVars['--bg-primary'],
          color: themeVars['--text-primary'],
          borderBottomColor: themeVars['--border'],
        },
        body: {
          background: themeVars['--bg-primary'],
          color: themeVars['--text-primary'],
        },
      }}
    >
      <div className="cache-panel">
        <section style={{ paddingBottom: 16, borderBottom: `1px solid ${themeVars['--border']}` }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, marginBottom: 8 }}>
            <BookOutlined /> 正文与图片
          </div>
          <p className="cache-tip">选一段章节存到本地，断网也能接着看。漫画会连图片一起下。</p>

          {displayComic && (
            <label className="cache-field">
              <span>下载画质</span>
              <Select
                value={qualityValue}
                onChange={(value) => {
                  const next = normalizeComicQuality(value);
                  setComicQuality(next);
                  writeComicDownloadQuality(next);
                }}
                disabled={qualityLocked}
                options={COMIC_QUALITY_OPTIONS.map((option) => ({
                  value: option.value,
                  label: option.value === 'low' ? '流畅 480p（更省流量）' : '原画（更清晰，占用更大）',
                }))}
                popupClassName="reader-select-popup"
                styles={{ popup: { root: popupStyle } }}
              />
            </label>
          )}
          <label className="cache-field">
            <span>从</span>
            <Select
              showSearch
              optionFilterProp="label"
              value={from || undefined}
              onChange={setFrom}
              disabled={offlineBusy || (!!offlineJob && offlineJob.state !== 'done')}
              options={chapterOptions}
              popupClassName="reader-select-popup"
              styles={{ popup: { root: popupStyle } }}
              placeholder="选择起始章节"
            />
          </label>
          <label className="cache-field">
            <span>到</span>
            <Select
              showSearch
              optionFilterProp="label"
              value={to || undefined}
              onChange={setTo}
              disabled={offlineBusy || (!!offlineJob && offlineJob.state !== 'done')}
              options={chapterOptions}
              popupClassName="reader-select-popup"
              styles={{ popup: { root: popupStyle } }}
              placeholder="选择结束章节"
            />
          </label>

          {(offline || offlineJob) && (
            <div className="cache-stat">
              已缓存 {cached} / {novelChapters} 章
              {displayComic && imageTotal > 0
                ? ` · 图 ${imageDone}/${imageTotal}`
                : ''}
              {displayComic
                ? ` · ${qualityValue === 'low' ? '流畅 480p' : '原画'}`
                : ''}
            </div>
          )}

          <div className="cache-actions">
            {offlineBusy ? (
              <button className="btn-secondary" onClick={cancel}>
                <InlineLoading
                  inline
                  text={offlineJob?.state === 'queued' ? '排队中…' : '缓存中…'}
                  extra={`${offlineJob?.cached ?? cached}/${offlineJob?.total ?? novelChapters}`}
                />
              </button>
            ) : needsResume ? (
              <button className="btn-primary" onClick={continueOffline}>
                <CaretRightOutlined /> {offlineState === 'error' ? '重试下载' : '继续下载'}
              </button>
            ) : offlineState === 'done' && displayComic && imageTotal > imageDone ? (
              <button className="btn-primary" onClick={continueOffline}>
                <CloudDownloadOutlined /> 补下载 {imageDone}/{imageTotal} 图
              </button>
            ) : (
              <button className="btn-primary" onClick={start} disabled={starting || !from || !to}>
                <CloudDownloadOutlined /> {starting ? '准备中…' : '开始缓存'}
              </button>
            )}
            {canClear && (
              <button className="btn-secondary" onClick={remove} title="删掉这本书的本地正文缓存">
                <DeleteOutlined /> 清除缓存
              </button>
            )}
          </div>

          {offlineBusy && offlineJob && (
            <p className="cache-tip">
              {`已缓存 ${cached}/${novelChapters} 章`}
              {offlineRate ? ` · ${offlineRate}` : ''}
              {offlineJob.failed ? ` · 失败 ${offlineJob.failed}` : ''}
            </p>
          )}
          {needsResume && offlineJob?.message && (
            <p className="cache-tip">{offlineJob.message}</p>
          )}
          {offlineError && (
            <p className="cache-err">{offlineError}</p>
          )}
        </section>

        <section style={{ paddingTop: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, marginBottom: 8 }}>
            <AudioOutlined /> 听书音频
          </div>
          <p className="cache-tip">AI 朗读和真人主播都会逐章落到本地；可选择要缓存的章节范围，断网后可继续播放已缓存章节。</p>

          <div className="cache-stat">
            当前音色：{currentAudioLabel}
          </div>
          <label className="cache-field">
            <span>下载</span>
            <Select
              showSearch
              optionFilterProp="label"
              value={downloadTone || undefined}
              onChange={setDownloadTone}
              disabled={!audioTones.length || audioBusy}
              options={audioTones.map((tone) => ({
                value: tone.key,
                label: tone.kind === 'narrator' ? `真人主播 · ${tone.title}` : `AI 朗读 · ${tone.title}`,
              }))}
              popupClassName="reader-select-popup"
              styles={{ popup: { root: popupStyle } }}
              placeholder={audioLoading ? '读取音色…' : '暂无可用音色'}
            />
          </label>
          <label className="cache-field">
            <span>{episodeMode ? '起始集' : '从'}</span>
            <Select
              showSearch
              optionFilterProp="label"
              value={audioStartId || undefined}
              onChange={chooseAudioStart}
              disabled={!audioRangeItems.length || audioBusy}
              options={audioOptions}
              popupClassName="reader-select-popup"
              styles={{ popup: { root: popupStyle } }}
              placeholder={episodeMode ? '选择起始分集' : '选择起始章节'}
            />
          </label>
          <label className="cache-field">
            <span>{episodeMode ? '结束集' : '到'}</span>
            <Select
              showSearch
              optionFilterProp="label"
              value={audioEndId || undefined}
              onChange={chooseAudioEnd}
              disabled={!audioRangeItems.length || audioBusy}
              options={audioOptions}
              popupClassName="reader-select-popup"
              styles={{ popup: { root: popupStyle } }}
              placeholder={episodeMode ? '选择结束分集' : '选择结束章节'}
            />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '8px 0', cursor: 'pointer' }}>
            <input
              type="checkbox"
            checked={audioRangeItems.length > 0 && audioStartIndex === 0}
              onChange={(e) => chooseAudioStart(
                e.target.checked
                  ? audioRangeItems[0]?.id || ''
                  : audioRangeItems[audioCurrentIndex]?.id || audioRangeItems[0]?.id || '',
              )}
              disabled={!audioRangeItems.length || audioBusy}
            />
            {episodeMode ? '从第一集开始（快捷切换起点）' : '从第一章开始（快捷切换起点）'}
          </label>

          {!api.canAudioCache ? (
            <p className="cache-err">当前服务端不支持按书统计听书缓存</p>
          ) : audioStats ? (
            <div className="cache-stat">
              已缓存 {audioStats.cached} / {audioRangeItems.length} {episodeMode ? '集' : '章'} · {formatBytes(audioStats.bytes)}
              {' · '}{downloadToneLabel}
            </div>
          ) : audioLoading ? (
            <div className="cache-stat">{episodeMode && !narrationEpisodes.length ? '正在读取主播分集…' : '正在核对本地音频文件…'}</div>
          ) : null}

          <div className="cache-actions">
            {audioBusy ? (
              <button className="btn-secondary" onClick={runAudioDownload}>
                <InlineLoading inline text="缓存中…" extra={`${audioJob?.done}/${audioJob?.total}`} />
              </button>
            ) : audioState === 'paused' ? (
              <button
                className="btn-primary"
                onClick={() => audioJob && resumeAudioJob(audioJob.key)}
              >
                <CaretRightOutlined /> 继续缓存（剩 {audioJob ? audioJob.total - audioJob.done : 0} {episodeMode ? '集' : '章'}）
              </button>
            ) : (
              <button
                className="btn-primary"
                onClick={runAudioDownload}
                disabled={!api.canAudioCache || !downloadTone || !audioRangeItems.length || audioRangeSize === 0}
              >
                <CloudDownloadOutlined /> {episodeMode ? '缓存有声分集' : '缓存听书音频'}
              </button>
            )}
            {audioStats && audioStats.cached > 0 && !audioBusy && (
              <button
                className="btn-secondary"
                onClick={clearAudio}
                title={episodeMode ? '清除这本有声书的全部分集音频' : '只清这本书当前音色的音频'}
              >
                <DeleteOutlined /> 清除音频
              </button>
            )}
          </div>

          {audioBusy && (
            <p className="cache-tip">
              正在处理 {audioJob?.done}/{audioJob?.total} {episodeMode ? '集' : '章'}
              {audioJob?.current ? ` · ${audioJob.current}` : ''}
              {audioJob?.percent ? ` · ${audioJob.percent}%` : ''}
              {audioJob?.failed ? ` · 失败 ${audioJob.failed}` : ''}
            </p>
          )}
          {audioJob && !audioBusy && audioState !== 'queued' && (
            <p className="cache-tip">
              {audioJob.message || (audioJob.state === 'done' ? '已完成' : '已结束')}
              {audioJob.failed ? ` · 失败 ${audioJob.failed} ${episodeMode ? '集' : '章'}` : ''}
            </p>
          )}
          {audioError && <p className="cache-err">{audioError}</p>}
        </section>
      </div>
    </Drawer>
  );

  return <ConfigProvider theme={antdReaderTheme}>{drawer}</ConfigProvider>;
}
