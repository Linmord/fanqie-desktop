import { useLocation, useNavigate } from 'react-router-dom';
import {
  CaretRightFilled, CloseOutlined, LoadingOutlined, PauseOutlined, StepBackwardFilled, StepForwardFilled,
} from '@ant-design/icons';
import { useAudio } from '@/stores/audio';

const clock = (s: number) => {
  if (!isFinite(s)) return '--:--';
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};

/** 全局迷你播放器：离开正文页后留在左下角，音频在后台继续 */
export default function MiniPlayer() {
  const nav = useNavigate();
  const loc = useLocation();
  const {
    open, bookId, bookTitle, chapterId, chapterTitle, chapters,
    playing, loading, time, error, toggle, step, close,
  } = useAudio();

  if (!open) return null;
  // 正在这本书的正文页：阅读页里有完整听书条，不重复显示
  if (loc.pathname.startsWith(`/reader/${bookId}/`)) return null;

  const idx = chapters.findIndex((c) => c.id === chapterId);
  const pct = isFinite(time.total) && time.total > 0 ? (time.cur / time.total) * 100 : 0;

  return (
    <div className={`mini-player${loc.pathname.startsWith('/reader/') ? ' in-reader' : ''}`}>
      <button className="mini-main" title="回到正文" onClick={() => nav(`/reader/${bookId}/${chapterId}`)}>
        <span className="mini-flag">最近在看</span>
        <span className="mini-title">{bookTitle || '番茄小说'}</span>
        <span className="mini-chapter">{error || chapterTitle}</span>
        <span className="mini-time">{error ? '' : `${clock(time.cur)} / ${clock(time.total)}`}</span>
        <span className="mini-progress"><i style={{ width: `${pct}%` }} /></span>
      </button>
      <div className="mini-actions">
        <button className="audio-btn" title="上一章" disabled={idx <= 0} onClick={() => step(-1)}>
          <StepBackwardFilled />
        </button>
        <button className="audio-btn audio-play mini-play" title={playing ? '暂停' : '播放'} onClick={toggle}>
          {loading ? <LoadingOutlined /> : playing ? <PauseOutlined /> : <CaretRightFilled />}
        </button>
        <button className="audio-btn" title="下一章" disabled={idx < 0 || idx >= chapters.length - 1} onClick={() => step(1)}>
          <StepForwardFilled />
        </button>
        <button className="audio-btn" title="关闭听书" onClick={close}>
          <CloseOutlined />
        </button>
      </div>
    </div>
  );
}
