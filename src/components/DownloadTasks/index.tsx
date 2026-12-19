import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  CaretRightOutlined,
  CheckOutlined,
  CloseOutlined,
  DownOutlined,
  DownloadOutlined,
  LoadingOutlined,
  PauseOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import {
  isDramaJobActive,
  useDramaDownloads,
  type DramaDownloadJob,
} from '@/stores/dramaDownloads';
import {
  isAudioJobActive,
  useAudioDownloads,
  type AudioDownloadJob,
} from '@/stores/audioDownloads';
import '@/styles/download-tasks.css';
import { imageSrc } from '@/utils/image';

interface DownloadTasksProps {
  open: boolean;
  onToggle: () => void;
  onOpen: () => void;
}

type TaskRow =
  | { kind: 'drama'; key: string; startedAt: number; active: boolean; job: DramaDownloadJob }
  | { kind: 'audio'; key: string; startedAt: number; active: boolean; job: AudioDownloadJob };

const dramaStateText = (job: DramaDownloadJob) => {
  if (job.state === 'queued') return '等待开始';
  if (job.state === 'downloading') return `第 ${job.index} 集 · ${job.percent}%`;
  if (job.state === 'paused') return job.message || '已暂停';
  if (job.state === 'done') return job.message || '下载完成';
  if (job.state === 'error') return job.error || '下载失败';
  return job.message || '已停止';
};

const audioStateText = (job: AudioDownloadJob) => {
  if (job.state === 'queued') return '等待开始';
  if (job.state === 'downloading') {
    return `${job.current || '准备音频'} · ${job.done}/${job.total} 章`;
  }
  if (job.state === 'paused') return job.message || '已暂停';
  if (job.state === 'done') return job.message || '缓存完成';
  if (job.state === 'error') return job.error || '缓存失败';
  return job.message || '已停止';
};

export default function DownloadTasks({ open, onToggle, onOpen }: DownloadTasksProps) {
  const dramaJobs = useDramaDownloads((s) => s.jobs);
  const pauseDrama = useDramaDownloads((s) => s.pause);
  const resumeDrama = useDramaDownloads((s) => s.resume);
  const removeDrama = useDramaDownloads((s) => s.remove);
  const stopDrama = useDramaDownloads((s) => s.stop);
  const audioJobs = useAudioDownloads((s) => s.jobs);
  const pauseAudio = useAudioDownloads((s) => s.pause);
  const resumeAudio = useAudioDownloads((s) => s.resume);
  const removeAudio = useAudioDownloads((s) => s.remove);
  const stopAudio = useAudioDownloads((s) => s.stop);
  const nav = useNavigate();

  const list = useMemo(() => {
    const rows: TaskRow[] = [
      ...Object.values(dramaJobs).map((job) => ({
        kind: 'drama' as const,
        key: `drama:${job.seriesId}`,
        startedAt: job.startedAt,
        active: isDramaJobActive(job),
        job,
      })),
      ...Object.values(audioJobs).map((job) => ({
        kind: 'audio' as const,
        key: `audio:${job.key}`,
        startedAt: job.startedAt,
        active: isAudioJobActive(job),
        job,
      })),
    ];
    return rows.sort((a, b) => {
      const active = Number(b.active) - Number(a.active);
      if (active) return active;
      return b.startedAt - a.startedAt;
    });
  }, [dramaJobs, audioJobs]);

  if (list.length === 0) return null;
  const active = list.filter((row) => row.active).length;
  const paused = list.filter((row) => row.job.state === 'paused').length;

  const openRow = (row: TaskRow) => {
    if (row.kind === 'drama') {
      nav(`/drama/${row.job.seriesId}`);
      return;
    }
    const job = row.job;
    const chapter = job.chapters[Math.min(job.nextIndex, job.chapters.length - 1)];
    nav(chapter ? `/reader/${job.bookId}/${chapter.id}` : '/bookshelf');
  };

  return (
    <section className={`sidebar-recent sidebar-downloads${open ? ' open' : ''}`} aria-label="下载任务">
      <button
        type="button"
        className="sidebar-recent-toggle"
        aria-expanded={open}
        title="下载任务"
        onClick={onToggle}
      >
        <DownloadOutlined />
        <span>下载任务</span>
        {(active > 0 || paused > 0) && (
          <span className="sidebar-recent-count">{active > 0 ? active : paused}</span>
        )}
        <DownOutlined className="sidebar-recent-arrow" />
      </button>
      {open && (
        <div className="sidebar-recent-body">
          <div className="sidebar-downloads-list">
            {list.map((row) => {
              const busy = row.active;
              const title = row.kind === 'drama' ? row.job.title : row.job.bookTitle;
              const cover = row.job.cover;
              const overall = row.job.overall;
              const state = row.job.state;
              const text = row.kind === 'drama' ? dramaStateText(row.job) : audioStateText(row.job);
              const onPause = () => {
                if (row.kind === 'drama') pauseDrama(row.job.seriesId);
                else pauseAudio(row.job.key);
              };
              const onResume = () => {
                onOpen();
                if (row.kind === 'drama') resumeDrama(row.job.seriesId);
                else resumeAudio(row.job.key);
              };
              const onStop = () => {
                if (row.kind === 'drama') stopDrama(row.job.seriesId);
                else stopAudio(row.job.key);
              };
              const onRemove = () => {
                if (row.kind === 'drama') removeDrama(row.job.seriesId);
                else removeAudio(row.job.key);
              };
              return (
                <div className={`sidebar-download-row ${state}`} key={row.key}>
                  <button
                    type="button"
                    className="sidebar-recent-item sidebar-download-main"
                    title={`${title} · ${text}`}
                    onClick={() => openRow(row)}
                  >
                    <span className="sidebar-recent-cover" aria-hidden>
                      <span>{title.slice(0, 1) || (row.kind === 'drama' ? '剧' : '书')}</span>
                      {cover && (
                        <img
                          src={imageSrc(cover)}
                          alt=""
                          loading="lazy"
                          draggable={false}
                          onError={(e) => {
                            e.currentTarget.style.display = 'none';
                          }}
                        />
                      )}
                    </span>
                    <span className="sidebar-recent-meta">
                      <span className="sidebar-recent-name">{title}</span>
                      <span className="sidebar-recent-sub">
                        {busy ? <LoadingOutlined /> : state === 'done' ? <CheckOutlined /> : state === 'paused' ? <PauseOutlined /> : <WarningOutlined />}
                        {text}
                      </span>
                    </span>
                  </button>
                  <div className="sidebar-download-side">
                    <span className="sidebar-download-percent">{overall}%</span>
                    <span className="sidebar-download-track" aria-hidden>
                      <i style={{ width: `${overall}%` }} />
                    </span>
                    <span className="sidebar-download-actions">
                      {busy && (
                        <button
                          type="button"
                          title="暂停下载"
                          aria-label={`暂停 ${title}`}
                          onClick={onPause}
                        >
                          <PauseOutlined />
                        </button>
                      )}
                      {state === 'paused' && (
                        <button
                          type="button"
                          title="继续下载"
                          aria-label={`继续 ${title}`}
                          onClick={onResume}
                        >
                          <CaretRightOutlined />
                        </button>
                      )}
                      {busy ? (
                        <button
                          type="button"
                          title="停止后续下载"
                          aria-label={`停止 ${title}`}
                          onClick={onStop}
                        >
                          <CloseOutlined />
                        </button>
                      ) : (
                        <button
                          type="button"
                          title="从列表移除"
                          aria-label={`移除 ${title}`}
                          onClick={onRemove}
                        >
                          <CloseOutlined />
                        </button>
                      )}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
          <button type="button" className="sidebar-recent-all" onClick={() => nav('/bookshelf?tab=offline')}>
            查看离线内容
          </button>
        </div>
      )}
    </section>
  );
}
