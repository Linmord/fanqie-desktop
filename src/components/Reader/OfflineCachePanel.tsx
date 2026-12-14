import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ConfigProvider, Drawer, Select } from 'antd';
import {
  AudioOutlined, BookOutlined, CloudDownloadOutlined, DeleteOutlined,
} from '@ant-design/icons';
import type { AudioTone, Chapter, OfflineItem } from '@/types';
import type { AudioCacheItem, AudioCacheStats } from '@/services/audioLocal';
import { rememberAudioDownload, syncAudioDownloads } from '@/services/audioLocal';
import * as api from '@/services/api';
import InlineLoading from '@/components/InlineLoading';
import { useReader } from '@/stores/reader';
import { savedToneForBook, useAudio } from '@/stores/audio';
import { useTheme } from '@/stores/theme';
import { toastError, toastInfo, toastOk } from '@/utils/toast';
import { readerAntdTheme, readerPopupStyle, readerThemeVars } from './readerTheme';

interface Props {
  open: boolean;
  onClose: () => void;
  bookId: string;
  bookTitle: string;
  cover?: string;
  comicLayout?: 'all' | 'vertical';
  chapters: Chapter[];
  /** 正文缓存进度变化后通知外面刷新目录里的勾 */
  onCachedChange: () => void;
}

interface AudioJob {
  done: number;
  total: number;
  failed: number;
  current: string;
  running: boolean;
  cancelled: boolean;
}

const RANGE_OPTIONS = 50;

const formatBytes = (bytes: number) => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

/** 等服务端把某一章音频准备好；缓存命中时 /audio-progress 直接返回 done。 */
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
    } catch {
      /* 进度拿不到就继续等 */
    }
    await new Promise((resolve) => setTimeout(resolve, 600));
  }
  return false;
};

const mergeAudioStat = (
  prev: AudioCacheStats | null,
  item: AudioCacheItem,
  toneId: string,
  total: number,
): AudioCacheStats => {
  const items = [...(prev?.items || [])];
  const index = items.findIndex((it) => it.chapterId === item.chapterId);
  if (index >= 0) items[index] = item;
  else items.push(item);
  return {
    toneId,
    total,
    cached: items.filter((it) => it.exists).length,
    bytes: items.reduce((sum, it) => sum + (it.bytes || 0), 0),
    items,
  };
};

/**
 * 正文页的离线缓存面板：正文/漫画与听书音频分开管理。
 * 听书缓存以服务端逐章 stat 的文件为准，不再用“曾经播放过”冒充已离线。
 */
export default function OfflineCachePanel({
  open, onClose, bookId, bookTitle, cover, comicLayout, chapters, onCachedChange,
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
  const audioToneKey = useAudio((s) => s.toneKey);
  const liveTones = useAudio((s) => s.tones);

  const [offline, setOffline] = useState<OfflineItem | null>(null);
  const [from, setFrom] = useState<string>('');
  const [to, setTo] = useState<string>('');
  const [starting, setStarting] = useState(false);
  const timer = useRef<number | null>(null);

  const [audioTones, setAudioTones] = useState<AudioTone[]>([]);
  const [downloadTone, setDownloadTone] = useState('');
  const [fromFirst, setFromFirst] = useState(false);
  const [audioStats, setAudioStats] = useState<AudioCacheStats | null>(null);
  const [audioError, setAudioError] = useState('');
  const [audioLoading, setAudioLoading] = useState(false);
  const [audioJob, setAudioJob] = useState<AudioJob | null>(null);
  const audioCancel = useRef(false);
  const chapterIds = useMemo(() => chapters.map((c) => c.id), [chapters]);

  const refresh = useCallback(() => {
    api.offlineStatus(bookId).then(setOffline).catch(() => undefined);
  }, [bookId]);

  const refreshAudioStats = useCallback(async (toneId = downloadTone) => {
    if (!bookId || !toneId || !chapterIds.length || !api.canAudioCache) {
      setAudioStats(null);
      return;
    }
    setAudioLoading(true);
    try {
      const stats = await api.audioCacheStats(bookId, chapterIds, toneId);
      setAudioStats(stats);
      syncAudioDownloads(bookId, stats.items.filter((it) => it.exists).map((it) => it.chapterId));
      setAudioError('');
    } catch (err) {
      setAudioError(err instanceof Error ? err.message : '读取听书缓存失败');
    } finally {
      setAudioLoading(false);
    }
  }, [bookId, chapterIds, downloadTone]);

  // 打开时读一次当前状态；默认选中全书前 RANGE_OPTIONS 章
  useEffect(() => {
    if (!open) return;
    refresh();
    setFrom((v) => v || chapters[0]?.id || '');
    setTo((v) => v || chapters[Math.min(chapters.length, RANGE_OPTIONS) - 1]?.id || '');
  }, [open, refresh, chapters]);

  // 下载中每 1.2s 拉一次正文缓存进度
  useEffect(() => {
    if (timer.current) window.clearInterval(timer.current);
    timer.current = null;
    if (offline?.state !== 'downloading') return;
    timer.current = window.setInterval(refresh, 1200);
    return () => {
      if (timer.current) window.clearInterval(timer.current);
    };
  }, [offline?.state, refresh]);

  useEffect(() => {
    if (!open || !bookId) return;
    const live = audioBookId === bookId && liveTones.length ? liveTones : null;
    if (live) {
      setAudioTones(live);
      return;
    }
    const toneBookId = audioBookId === bookId && audioEditionId ? audioEditionId : bookId;
    let dropped = false;
    setAudioLoading(true);
    api.audioTones(toneBookId)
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

  useEffect(() => () => {
    audioCancel.current = true;
  }, []);

  const start = useCallback(() => {
    if (!bookId) return;
    setStarting(true);
    api
      .offlineDownload(bookId, bookTitle, { from, to, cover: cover || '', comicLayout })
      .then((it) => {
        setOffline(it);
        refresh();
      })
      .catch((e) => toastError(e, '开始下载失败'))
      .finally(() => setStarting(false));
  }, [bookId, bookTitle, from, to, cover, comicLayout, refresh]);

  const cancel = useCallback(() => {
    api.offlineCancel(bookId).then(setOffline).catch(() => undefined);
  }, [bookId]);

  const remove = useCallback(() => {
    api
      .offlineRemove(bookId)
      .then(() => {
        setOffline(null);
        onCachedChange();
      })
      .catch((e) => toastError(e, '删除离线缓存失败'));
  }, [bookId, onCachedChange]);

  // 正文缓存写盘后目录的勾要跟着变，下载完通知一次
  useEffect(() => {
    if (offline?.state === 'done') onCachedChange();
  }, [offline?.state, offline?.cached, onCachedChange]);

  const chapterOptions = useMemo(
    () => chapters.map((c, i) => ({ value: c.id, label: `${i + 1}. ${c.title}` })),
    [chapters],
  );

  const novelChapters = offline?.chapters || offline?.total || chapters.length;
  const cached = offline?.cached ?? 0;
  const currentAudioTone = audioBookId === bookId
    ? audioTones.find((tone) => tone.key === audioToneKey)
    : undefined;
  const currentAudioLabel = audioBookId === bookId
    ? currentAudioTone?.title || audioToneKey || '未选择'
    : '未开始听书';
  const downloadToneLabel = audioTones.find((tone) => tone.key === downloadTone)?.title || downloadTone;
  const audioStartIndex = (() => {
    if (fromFirst) return 0;
    const id = audioBookId === bookId && audioChapterId ? audioChapterId : readerCurrentId;
    const index = chapters.findIndex((c) => c.id === id);
    return index >= 0 ? index : 0;
  })();

  const runAudioDownload = async () => {
    if (!api.canAudioCache || !downloadTone || audioTones.length === 0) return;
    if (audioJob?.running) {
      audioCancel.current = true;
      return;
    }
    const tone = audioTones.find((it) => it.key === downloadTone);
    if (!tone) return;
    const queue = chapters.slice(audioStartIndex);
    if (!queue.length) {
      toastInfo('当前章之后没有可下载章节');
      return;
    }
    audioCancel.current = false;
    let done = 0;
    let failed = 0;
    setAudioJob({ done, total: queue.length, failed, current: '', running: true, cancelled: false });
    for (const chapter of queue) {
      if (audioCancel.current) break;
      setAudioJob((job) => job && { ...job, current: chapter.title });
      try {
        let cacheItemId = chapter.id;
        let cacheTone = downloadTone;
        if (tone.kind === 'narrator') {
          const abookId = downloadTone.slice('abook:'.length) || audioEditionId;
          if (!abookId) throw new Error('主播音色缺少有声书 id');
          const narration = await api.audioNarration(bookId, chapter.id, abookId);
          cacheItemId = narration.audioItemId || '';
          cacheTone = '0';
          if (!cacheItemId) throw new Error('没有找到这一章的主播音轨');
        } else {
          const toneNumber = Number(downloadTone);
          if (!Number.isFinite(toneNumber)) throw new Error('AI 音色 id 不合法');
          await api.audioPlayInfo(chapter.id, toneNumber);
        }
        const ready = await waitAudioReady(cacheItemId, cacheTone, () => audioCancel.current);
        if (audioCancel.current) break;
        if (!ready) {
          failed++;
        } else {
          rememberAudioDownload({
            bookId,
            bookTitle,
            chapterId: chapter.id,
            chapterTitle: chapter.title,
            chapterIndex: chapters.findIndex((c) => c.id === chapter.id),
            chapters: chapters.length,
          });
          const one = await api.audioCacheStats(bookId, [chapter.id], downloadTone).catch(() => null);
          const item = one?.items[0];
          if (item) {
            setAudioStats((prev) => mergeAudioStat(prev, item, downloadTone, chapters.length));
          }
        }
      } catch {
        if (!audioCancel.current) failed++;
      }
      done++;
      setAudioJob({
        done,
        total: queue.length,
        failed,
        current: chapter.title,
        running: true,
        cancelled: false,
      });
    }
    const stopped = audioCancel.current;
    setAudioJob({
      done,
      total: queue.length,
      failed,
      current: '',
      running: false,
      cancelled: stopped,
    });
    await refreshAudioStats(downloadTone);
    if (stopped) toastInfo(`已停止：完成 ${done - failed} 章，失败 ${failed} 章`);
    else if (failed) toastError(`完成 ${done - failed} 章，${failed} 章失败`);
    else toastOk(`已缓存 ${done} 章听书音频`);
  };

  const clearAudio = async () => {
    if (!api.canAudioCache || !downloadTone || !chapterIds.length) return;
    const keepItemId = audioBookId === bookId && audioToneKey === downloadTone ? audioChapterId : '';
    try {
      const result = await api.audioCacheClear(bookId, chapterIds, downloadTone, keepItemId);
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

          <label className="cache-field">
            <span>从</span>
            <Select
              showSearch
              optionFilterProp="label"
              value={from || undefined}
              onChange={setFrom}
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
              options={chapterOptions}
              popupClassName="reader-select-popup"
              styles={{ popup: { root: popupStyle } }}
              placeholder="选择结束章节"
            />
          </label>

          {offline && (
            <div className="cache-stat">
              已缓存 {cached} / {novelChapters} 章
              {offline.comic && (offline.images || 0) > 0
                ? ` · 图 ${offline.imagesDone || 0}/${offline.images}`
                : ''}
            </div>
          )}

          <div className="cache-actions">
            {offline?.state === 'downloading' ? (
              <button className="btn-secondary" onClick={cancel}>
                <InlineLoading inline text="缓存中…" extra={`${offline.done}/${offline.total}`} />
              </button>
            ) : (
              <button className="btn-primary" onClick={start} disabled={starting || !from || !to}>
                <CloudDownloadOutlined /> {starting ? '准备中…' : '开始缓存'}
              </button>
            )}
            {offline && offline.state !== 'downloading' && cached > 0 && (
              <button className="btn-secondary" onClick={remove} title="删掉这本书的本地正文缓存">
                <DeleteOutlined /> 清除缓存
              </button>
            )}
          </div>

          {offline?.state === 'error' && offline.error && (
            <p className="cache-err">{offline.error}</p>
          )}
        </section>

        <section style={{ paddingTop: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, marginBottom: 8 }}>
            <AudioOutlined /> 听书音频
          </div>
          <p className="cache-tip">AI 朗读和真人主播都会逐章落到本地；断网后可继续播放已缓存章节。</p>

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
              disabled={!audioTones.length || audioJob?.running}
              options={audioTones.map((tone) => ({
                value: tone.key,
                label: tone.kind === 'narrator' ? `真人主播 · ${tone.title}` : `AI 朗读 · ${tone.title}`,
              }))}
              popupClassName="reader-select-popup"
              styles={{ popup: { root: popupStyle } }}
              placeholder={audioLoading ? '读取音色…' : '暂无可用音色'}
            />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '8px 0', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={fromFirst}
              onChange={(e) => setFromFirst(e.target.checked)}
              disabled={audioJob?.running}
            />
            从第一章开始（默认从当前章到书末）
          </label>

          {!api.canAudioCache ? (
            <p className="cache-err">当前服务端不支持按书统计听书缓存</p>
          ) : audioStats ? (
            <div className="cache-stat">
              已缓存 {audioStats.cached} / {chapters.length} 章 · {formatBytes(audioStats.bytes)}
              {' · '}{downloadToneLabel}
            </div>
          ) : audioLoading ? (
            <div className="cache-stat">正在核对本地音频文件…</div>
          ) : null}

          <div className="cache-actions">
            {audioJob?.running ? (
              <button className="btn-secondary" onClick={runAudioDownload}>
                <InlineLoading inline text="缓存中…" extra={`${audioJob.done}/${audioJob.total}`} />
              </button>
            ) : (
              <button
                className="btn-primary"
                onClick={runAudioDownload}
                disabled={!api.canAudioCache || !downloadTone || !chapters.length}
              >
                <CloudDownloadOutlined /> 缓存听书音频
              </button>
            )}
            {audioStats && audioStats.cached > 0 && !audioJob?.running && (
              <button className="btn-secondary" onClick={clearAudio} title="只清这本书当前音色的音频">
                <DeleteOutlined /> 清除音频
              </button>
            )}
          </div>

          {audioJob?.running && (
            <p className="cache-tip">
              正在处理 {audioJob.done}/{audioJob.total} 章
              {audioJob.current ? ` · ${audioJob.current}` : ''}
              {audioJob.failed ? ` · 失败 ${audioJob.failed}` : ''}
            </p>
          )}
          {audioJob && !audioJob.running && (
            <p className="cache-tip">
              {audioJob.cancelled ? '已取消' : '已完成'}：成功 {audioJob.done - audioJob.failed} 章
              {audioJob.failed ? `，失败 ${audioJob.failed} 章` : ''}
            </p>
          )}
          {audioError && <p className="cache-err">{audioError}</p>}
        </section>
      </div>
    </Drawer>
  );

  return <ConfigProvider theme={antdReaderTheme}>{drawer}</ConfigProvider>;
}
