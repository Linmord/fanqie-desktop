import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Popover, Slider } from 'antd';
import {
  CaretRightOutlined,
  CommentOutlined,
  FullscreenExitOutlined,
  FullscreenOutlined,
  MessageOutlined,
  MobileOutlined,
  MutedOutlined,
  PauseOutlined,
  SoundOutlined,
  StepBackwardOutlined,
  StepForwardOutlined,
  SwapOutlined,
} from '@ant-design/icons';
import EmojiPicker, { loadEmojiMap } from '@/components/EmojiPicker';
import * as api from '@/services/api';
import { patchAppState, readAppState } from '@/services/appState';
import { useAccount } from '@/stores/account';
import type { DramaPlay } from '@/types';
import { toastError, toastOk } from '@/utils/toast';

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4, 5];
const RATIOS = ['contain', 'cover', 'fill'] as const;
const RATIO_LABEL: Record<(typeof RATIOS)[number], string> = {
  contain: '完整显示',
  cover: '裁切铺满',
  fill: '拉伸铺满',
};
const RESOLUTIONS = ['自动', '1080p', '720p', '480p'] as const;
const DANMAKU_TRAVEL_MS = 8000;
const DANMAKU_LANES = 6;
const PLAYER_PREFS_KEY = 'fanqie.drama.player-prefs.v1';
const COMMENT_MAX_LENGTH = 50;

const COMMENT_CSS = `
.drama-comment-row {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 0 6px;
  padding: 6px 8px;
  border-radius: 10px;
  background: rgba(0, 0, 0, 0.46);
}
.drama-comment-input {
  flex: 1;
  min-width: 0;
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--reader-border, rgba(255, 255, 255, 0.22));
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.1);
  color: #fff;
  font-size: 13px;
  outline: none;
}
.drama-comment-input::placeholder { color: rgba(255, 255, 255, 0.55); }
.drama-comment-input:focus { border-color: var(--reader-border, rgba(255, 255, 255, 0.62)); }
.drama-comment-send {
  flex: none;
  height: 30px;
  padding: 0 12px;
  border: none;
  border-radius: 8px;
  background: var(--accent, #c96442);
  color: #fff;
  font-size: 13px;
  cursor: pointer;
  transition: opacity 0.14s ease;
}
.drama-comment-send:disabled { opacity: 0.5; cursor: default; }
`;

function getPlayerPopupContainer() {
  return (document.fullscreenElement as HTMLElement | null) || document.body;
}

type PlayerPrefs = {
  rate: number;
  volume: number;
  ratio: (typeof RATIOS)[number];
  danmakuOn: boolean;
};

type DanmakuItem = {
  id: string;
  time: number;
  text: string;
  color: string;
};

type ActiveDanmaku = DanmakuItem & {
  key: string;
  lane: number;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function readPlayerPrefs(): PlayerPrefs {
  const saved = asRecord(readAppState().playerPrefs);
  if (saved) return normalizePlayerPrefs(saved);
  try {
    const raw = asRecord(JSON.parse(localStorage.getItem(PLAYER_PREFS_KEY) || 'null'));
    const rate = typeof raw?.rate === 'number' && RATES.includes(raw.rate) ? raw.rate : 1;
    const volume = typeof raw?.volume === 'number' && Number.isFinite(raw.volume)
      ? Math.min(1, Math.max(0, raw.volume))
      : 1;
    return {
      rate,
      volume,
      ratio: RATIOS.includes(raw?.ratio as (typeof RATIOS)[number])
        ? (raw?.ratio as (typeof RATIOS)[number])
        : 'contain',
      danmakuOn: raw?.danmakuOn !== false,
    };
  } catch {
    return { rate: 1, volume: 1, ratio: 'contain', danmakuOn: true };
  }
}

function normalizePlayerPrefs(raw: Record<string, unknown>): PlayerPrefs {
  const rate = typeof raw.rate === 'number' && RATES.includes(raw.rate) ? raw.rate : 1;
  const volume = typeof raw.volume === 'number' && Number.isFinite(raw.volume)
    ? Math.min(1, Math.max(0, raw.volume))
    : 1;
  return {
    rate,
    volume,
    ratio: RATIOS.includes(raw.ratio as (typeof RATIOS)[number])
      ? (raw.ratio as (typeof RATIOS)[number])
      : 'contain',
    danmakuOn: raw.danmakuOn !== false,
  };
}

function writePlayerPrefs(prefs: PlayerPrefs) {
  void patchAppState({ playerPrefs: prefs });
  try {
    localStorage.setItem(PLAYER_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* 偏好存不下不影响本次播放 */
  }
}

function firstText(...values: unknown[]) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

function parseTime(value: unknown): number | null {
  let seconds: number | null = null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    seconds = value;
  } else if (typeof value === 'string') {
    const text = value.trim();
    const clock = text.match(/^(\d+):(\d{1,2})(?:\.(\d+))?$/);
    if (clock) {
      seconds = Number(clock[1]) * 60 + Number(clock[2]) + Number(`0.${clock[3] || 0}`);
    } else {
      const parsed = Number(text.replace(',', '.'));
      if (Number.isFinite(parsed)) seconds = parsed;
    }
  }
  if (seconds == null || seconds < 0) return null;
  // 后端若把毫秒当时间传，短剧的单集时长不会超过一万秒，按毫秒归一。
  return seconds > 10000 ? seconds / 1000 : seconds;
}

function parseColor(value: unknown) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const hex = Math.trunc(value).toString(16).slice(-6).padStart(6, '0');
    return `#${hex}`;
  }
  if (typeof value === 'string') {
    const text = value.trim();
    if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(text)) return text;
    if (/^[0-9a-f]{6}$/i.test(text)) return `#${text}`;
    if (/^(0x)?\d+$/i.test(text)) {
      const numeric = Number(text.replace(/^0x/i, '0x'));
      if (Number.isFinite(numeric) && numeric >= 0) {
        return `#${Math.trunc(numeric).toString(16).slice(-6).padStart(6, '0')}`;
      }
    }
  }
  return '#fff';
}

function normalizeDanmaku(raw: unknown): DanmakuItem[] {
  if (!Array.isArray(raw)) return [];
  const items: DanmakuItem[] = [];
  raw.forEach((value, index) => {
    const tuple = Array.isArray(value) ? value : null;
    const item = tuple ? null : asRecord(value);
    const time = parseTime(
      tuple
        ? tuple[0]
        : item?.time ?? item?.t ?? item?.showTime ?? item?.show_time ?? item?.progress
          ?? item?.offset ?? item?.start ?? item?.startTime ?? item?.start_time ?? item?.timestamp,
    );
    const text = firstText(
      tuple
        ? tuple[1]
        : item?.text ?? item?.content ?? item?.message ?? item?.msg ?? item?.body ?? item?.danmaku,
    ).replace(/\s+/g, ' ').trim();
    if (time == null || !text) return;
    const id = tuple
      ? `${time}-${index}-${text}`
      : firstText(item?.id, item?.danmakuId, item?.danmaku_id) || `${time}-${index}-${text}`;
    items.push({
      id,
      time,
      text,
      color: parseColor(tuple ? tuple[2] : item?.color ?? item?.fontColor ?? item?.font_color),
    });
  });
  const sorted = items.sort((a, b) => a.time - b.time);
  const seenIds = new Set<string>();
  const kept: DanmakuItem[] = [];
  for (const item of sorted) {
    if (seenIds.has(item.id)) continue;
    const nearDuplicate = kept.some((one) => (
      one.text === item.text
      && Math.abs(one.time - item.time) <= 1.8
    ));
    if (nearDuplicate) continue;
    seenIds.add(item.id);
    kept.push(item);
  }
  return kept;
}

/** 弹幕正文里的 [笑哭] 这类 token 换成表情图；认不出来的原样保留 */
function DanmakuText({ text, emojis }: { text: string; emojis: Record<string, string> }) {
  if (!text.includes('[')) return <>{text}</>;
  return (
    <>
      {text.split(/(\[[^[\]]{1,8}\])/).map((part, i) => {
        const face = emojis[part];
        if (!face) return part;
        const isImage = /^(https?:)?\/\//i.test(face) || face.startsWith('/') || face.startsWith('data:');
        return isImage
          ? <img key={i} className="drama-danmaku-emoji" src={face} referrerPolicy="no-referrer" alt={part} title={part} />
          : <span key={i}>{face}</span>;
      })}
    </>
  );
}

function DanmakuLayer({
  videoRef,
  videoId,
  items,
  loading,
  error,
  enabled,
  emojis,
  self,
}: {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  videoId: string;
  items: DanmakuItem[];
  loading: boolean;
  error: boolean;
  enabled: boolean;
  emojis: Record<string, string>;
  /** 自己刚发的一条：不等下一次拉取，立刻上屏 */
  self: { key: number; text: string } | null;
}) {
  const [active, setActive] = useState<ActiveDanmaku[]>([]);
  const [playing, setPlaying] = useState(false);
  // 顶部提示只短暂出现：空列表每集只提一次，加载/失败各自 3 秒后退场
  const [hint, setHint] = useState('');
  const emptyHintShown = useRef(false);
  const lastTime = useRef(0);
  const lane = useRef(0);
  const seq = useRef(0);
  const recentText = useRef(new Map<string, number>());

  // 换集后允许再提示一次「暂无弹幕」
  useEffect(() => {
    emptyHintShown.current = false;
    setHint('');
  }, [videoId]);

  // 自己发的弹幕直接塞进当前这一屏，不参与「按时间轴扫描」那套
  useEffect(() => {
    if (!self || !enabled) return;
    setActive((list) => [
      ...list,
      {
        id: `self-${self.key}`,
        time: videoRef.current?.currentTime ?? 0,
        text: self.text,
        color: '#fff',
        key: `self-${self.key}-${seq.current++}`,
        lane: lane.current++ % DANMAKU_LANES,
      },
    ]);
  }, [self, enabled, videoRef]);

  useEffect(() => {
    if (!enabled) {
      setActive([]);
      setPlaying(false);
      return;
    }
    const el = videoRef.current;
    if (!el) return;

    let raf = 0;
    setActive([]);
    recentText.current.clear();
    setPlaying(!el.paused);
    lastTime.current = el.currentTime > 0 ? el.currentTime - 0.25 : -0.001;

    const add = (item: DanmakuItem) => {
      const now = videoRef.current?.currentTime ?? item.time;
      const previous = recentText.current.get(item.text);
      if (previous != null && Math.abs(now - previous) <= 2.2) return;
      recentText.current.set(item.text, now);
      if (recentText.current.size > 120) {
        for (const [text, at] of recentText.current) {
          if (now - at > 12) recentText.current.delete(text);
        }
      }
      const key = `${item.id}-${seq.current++}`;
      const next: ActiveDanmaku = {
        ...item,
        key,
        lane: lane.current++ % DANMAKU_LANES,
      };
      setActive((list) => [...list, next]);
    };

    const tick = () => {
      const now = el.currentTime;
      const from = lastTime.current;
      if (now < from - 0.25) {
        setActive([]);
      } else if (now - from < 1.5) {
        const upper = now + 0.08;
        for (const item of items) {
          if (item.time > from && item.time <= upper) add(item);
        }
      }
      lastTime.current = now;
      raf = requestAnimationFrame(tick);
    };

    const stop = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    };
    const start = () => {
      stop();
      raf = requestAnimationFrame(tick);
    };
    const onPlay = () => {
      setPlaying(true);
      start();
    };
    const onPause = () => {
      setPlaying(false);
      stop();
    };
    const onSeeking = () => {
      stop();
      setActive([]);
      recentText.current.clear();
      lastTime.current = Math.max(-0.001, el.currentTime - 0.25);
    };
    const onSeeked = () => {
      setActive([]);
      recentText.current.clear();
      lastTime.current = el.currentTime > 0 ? el.currentTime - 0.25 : -0.001;
      if (!el.paused) start();
    };
    const onEnded = () => {
      stop();
      setPlaying(false);
      setActive([]);
    };

    el.addEventListener('play', onPlay);
    el.addEventListener('pause', onPause);
    el.addEventListener('seeking', onSeeking);
    el.addEventListener('seeked', onSeeked);
    el.addEventListener('ended', onEnded);
    if (!el.paused) start();

    return () => {
      stop();
      el.removeEventListener('play', onPlay);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('seeking', onSeeking);
      el.removeEventListener('seeked', onSeeked);
      el.removeEventListener('ended', onEnded);
    };
  }, [enabled, items, videoId, videoRef]);

  const message = loading
    ? '弹幕加载中…'
    : error
      ? '弹幕加载失败'
      : items.length === 0
        ? '暂无弹幕'
        : '';

  useEffect(() => {
    if (!enabled || !message) {
      setHint('');
      return;
    }
    // 空列表是最吵的那条：一集只出现一次，之后不再打扰
    const once = message === '暂无弹幕';
    if (once) {
      if (emptyHintShown.current) return;
      emptyHintShown.current = true;
    }
    setHint(message);
    const timer = window.setTimeout(() => setHint(''), once ? 2500 : 3000);
    return () => window.clearTimeout(timer);
  }, [enabled, message, videoId]);

  if (!enabled) return null;
  const hintTTL = message === '暂无弹幕' ? '2500ms' : '3000ms';

  return (
    <div className={`drama-danmaku-layer${playing ? '' : ' paused'}`} aria-hidden>
      {active.map((item) => (
        <span
          key={item.key}
          className="drama-danmaku-item"
          style={{
            '--lane': item.lane,
            '--danmaku-duration': `${DANMAKU_TRAVEL_MS}ms`,
            color: item.color,
          } as CSSProperties}
          onAnimationEnd={() => setActive((list) => list.filter((one) => one.key !== item.key))}
        >
          <DanmakuText text={item.text} emojis={emojis} />
        </span>
      ))}
      {hint && (
        <span className="drama-danmaku-empty" style={{ '--hint-ttl': hintTTL } as CSSProperties}>
          {hint}
        </span>
      )}
    </div>
  );
}

interface Props {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  data: DramaPlay;
  portrait: boolean;
  onTogglePortrait: () => void;
  onSwitch: (videoId: string) => void;
}

/** 自绘播放器控制条：播放/进度、倍速、画面、分辨率、弹幕、音量、竖屏与全屏。 */
export default function DramaControls({
  videoRef,
  data,
  portrait,
  onTogglePortrait,
  onSwitch,
}: Props) {
  const [initialPrefs] = useState(readPlayerPrefs);
  const [playing, setPlaying] = useState(false);
  const [cur, setCur] = useState(0);
  const [total, setTotal] = useState(0);
  const [rate, setRate] = useState(initialPrefs.rate);
  const [volume, setVolume] = useState(initialPrefs.volume);
  const [volumeOpen, setVolumeOpen] = useState(false);
  const [rateOpen, setRateOpen] = useState(false);
  const [ratio, setRatio] = useState<(typeof RATIOS)[number]>(initialPrefs.ratio);
  const [ratioOpen, setRatioOpen] = useState(false);
  const [resOpen, setResOpen] = useState(false);
  const [danmakuOn, setDanmakuOn] = useState(initialPrefs.danmakuOn);
  const [danmakuItems, setDanmakuItems] = useState<DanmakuItem[]>([]);
  const [danmakuLoading, setDanmakuLoading] = useState(true);
  const [danmakuError, setDanmakuError] = useState(false);
  // 弹幕正文里的表情码要和评论用同一份表情表，否则只显示 [笑哭] 原文
  const [emojis, setEmojis] = useState<Record<string, string>>({});
  const [fullscreen, setFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [shortcutHint, setShortcutHint] = useState('');
  const { user } = useAccount();
  const [commentOpen, setCommentOpen] = useState(false);
  const [commentText, setCommentText] = useState('');
  const [commentSending, setCommentSending] = useState(false);
  // 自己刚发的弹幕：加一版 key 触发 DanmakuLayer 立刻上屏
  const [selfDanmaku, setSelfDanmaku] = useState<{ key: number; text: string } | null>(null);
  const commentRow = useRef<HTMLDivElement | null>(null);
  const commentInput = useRef<HTMLInputElement | null>(null);
  const commentBlurTimer = useRef(0);
  const controlsHideTimer = useRef(0);
  const shortcutHintTimer = useRef(0);
  const lastAudible = useRef(initialPrefs.volume > 0 ? initialPrefs.volume : 1);
  const episodeDuration = Math.max(
    0,
    Math.round(data.episodes.find((episode) => episode.videoId === data.videoId)?.duration ?? 0),
  );

  useEffect(() => {
    setPlaying(false);
    setCur(0);
    setTotal(0);
    setSelfDanmaku(null);
  }, [data.videoId]);

  useEffect(() => {
    const el = videoRef.current;
    const applyPreferences = () => {
      if (!el) return;
      el.playbackRate = rate;
      el.volume = volume;
      el.muted = volume <= 0;
      el.style.objectFit = ratio;
    };
    applyPreferences();
    if (!el) return;
    el.addEventListener('loadedmetadata', applyPreferences);
    el.addEventListener('canplay', applyPreferences);
    return () => {
      el.removeEventListener('loadedmetadata', applyPreferences);
      el.removeEventListener('canplay', applyPreferences);
    };
  }, [data.videoId, rate, ratio, videoRef, volume]);

  useEffect(() => {
    writePlayerPrefs({ rate, volume, ratio, danmakuOn });
  }, [danmakuOn, rate, ratio, volume]);

  useEffect(() => {
    let alive = true;
    void loadEmojiMap(data.seriesId).then((map) => {
      if (alive) setEmojis(map);
    }).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [data.seriesId]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onTime = () => {
      setCur(el.currentTime);
      setTotal(el.duration || 0);
    };
    const onVolume = () => {
      const next = el.muted ? 0 : el.volume;
      setVolume(next);
      if (next > 0) lastAudible.current = next;
    };
    setPlaying(!el.paused);
    setCur(el.currentTime);
    setTotal(el.duration || 0);
    el.addEventListener('play', onPlay);
    el.addEventListener('pause', onPause);
    el.addEventListener('timeupdate', onTime);
    el.addEventListener('durationchange', onTime);
    el.addEventListener('volumechange', onVolume);
    return () => {
      el.removeEventListener('play', onPlay);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('timeupdate', onTime);
      el.removeEventListener('durationchange', onTime);
      el.removeEventListener('volumechange', onVolume);
    };
  }, [videoRef, data.videoId]);

  useEffect(() => {
    // 桌面壳走的是系统级全屏，不触发 fullscreenchange；统一订阅 api 的两种来源
    void api.isFullScreen().then(setFullscreen);
    return api.onFullScreenChange(setFullscreen);
  }, []);

  const controlsPinned = volumeOpen || rateOpen || ratioOpen || resOpen || commentOpen;

  useEffect(() => {
    const player = videoRef.current?.parentElement;
    window.clearTimeout(controlsHideTimer.current);
    if (!playing || controlsPinned) {
      setControlsVisible(true);
      return;
    }
    const hideControls = () => setControlsVisible(false);
    const showControls = () => {
      setControlsVisible(true);
      window.clearTimeout(controlsHideTimer.current);
      controlsHideTimer.current = window.setTimeout(hideControls, 2600);
    };
    const onMouseLeave = () => {
      window.clearTimeout(controlsHideTimer.current);
      hideControls();
    };
    showControls();
    player?.addEventListener('mousemove', showControls, { passive: true });
    player?.addEventListener('mouseleave', onMouseLeave);
    player?.addEventListener('touchstart', showControls, { passive: true });
    player?.addEventListener('focusin', showControls);
    window.addEventListener('keydown', showControls);
    return () => {
      window.clearTimeout(controlsHideTimer.current);
      player?.removeEventListener('mousemove', showControls);
      player?.removeEventListener('mouseleave', onMouseLeave);
      player?.removeEventListener('touchstart', showControls);
      player?.removeEventListener('focusin', showControls);
      window.removeEventListener('keydown', showControls);
    };
  }, [controlsPinned, playing, videoRef]);

  // 弹幕接口按当前集拉取，归一化后驱动覆盖层。
  useEffect(() => {
    let alive = true;
    setDanmakuItems([]);
    setDanmakuLoading(true);
    setDanmakuError(false);
    api
      .dramaDanmaku(data.videoId, data.seriesId, 0, episodeDuration)
      .then((res) => {
        if (!alive) return;
        setDanmakuItems(normalizeDanmaku(res?.items));
      })
      .catch(() => {
        if (!alive) return;
        setDanmakuItems([]);
        setDanmakuError(true);
      })
      .finally(() => {
        if (alive) setDanmakuLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [data.videoId, data.seriesId, episodeDuration]);

  const togglePlay = () => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) el.play().catch(() => {});
    else el.pause();
  };

  useEffect(() => () => window.clearTimeout(commentBlurTimer.current), []);

  const appendEmoji = (token: string) => {
    setCommentText((prev) => `${prev}${token}`.slice(0, COMMENT_MAX_LENGTH));
    commentInput.current?.focus();
  };

  /** 输入框失焦收起；点表情面板或行内按钮导致的失焦不算离开。 */
  const handleCommentBlur = () => {
    window.clearTimeout(commentBlurTimer.current);
    commentBlurTimer.current = window.setTimeout(() => {
      const active = document.activeElement as HTMLElement | null;
      if (active && (commentRow.current?.contains(active) || active.closest('.ant-popover'))) return;
      if (document.querySelector('.ant-popover:hover')) return;
      setCommentOpen(false);
    }, 150);
  };

  const submitComment = async () => {
    const text = commentText.trim();
    if (!text || commentSending) return;
    setCommentSending(true);
    try {
      const offset = Math.max(0, Math.round((videoRef.current?.currentTime || 0) * 1000));
      await api.dramaDanmakuAdd(data.videoId, data.seriesId, text, offset);
      // 不等下一次拉取：交给 DanmakuLayer 直接上屏
      setSelfDanmaku({ key: Date.now(), text });
      setCommentText('');
      setCommentOpen(false);
      toastOk('弹幕已发送');
    } catch (err) {
      toastError(err, '发送失败');
    } finally {
      setCommentSending(false);
    }
  };

  const seek = (sec: number) => {
    const el = videoRef.current;
    if (!el || !Number.isFinite(sec)) return;
    el.currentTime = Math.min(el.duration || 0, Math.max(0, sec));
  };

  const applyRatio = (next: (typeof RATIOS)[number]) => {
    setRatio(next);
    if (videoRef.current) videoRef.current.style.objectFit = next;
    setRatioOpen(false);
  };

  const setVolumeValue = (percent: number) => {
    const next = Math.min(100, Math.max(0, percent)) / 100;
    const el = videoRef.current;
    if (el) {
      el.muted = next <= 0;
      el.volume = next;
    }
    setVolume(next);
    if (next > 0) lastAudible.current = next;
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable], .ant-slider, [role="slider"], .ant-popover')) return;
      if (controlsPinned || event.isComposing) return;
      const player = videoRef.current?.closest('.drama-player');
      if (!(player instanceof HTMLElement)) return;
      if (!target?.closest('.drama-player') && !player.matches(':hover') && !player.contains(document.activeElement)) return;
      const modal = document.querySelector('.ant-drawer-open, .ant-modal-wrap');
      if (modal) {
        const style = window.getComputedStyle(modal);
        if (style.display !== 'none' && style.visibility !== 'hidden') return;
      }
      const el = videoRef.current;
      if (!el) return;
      event.preventDefault();
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        const delta = event.key === 'ArrowLeft' ? -5 : 5;
        seek(el.currentTime + delta);
        setShortcutHint(`${delta > 0 ? '+' : ''}${delta} 秒`);
      } else {
        const current = el.muted ? 0 : el.volume;
        const delta = event.key === 'ArrowUp' ? 5 : -5;
        const percent = Math.round(current * 100) + delta;
        setVolumeValue(percent);
        setShortcutHint(`音量 ${Math.min(100, Math.max(0, percent))}%`);
      }
      window.clearTimeout(shortcutHintTimer.current);
      shortcutHintTimer.current = window.setTimeout(() => setShortcutHint(''), 1200);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [controlsPinned, videoRef, volume]);

  useEffect(() => () => window.clearTimeout(shortcutHintTimer.current), []);

  const stepEpisode = (dir: number) => {
    const at = data.episodes.findIndex((e) => e.videoId === data.videoId);
    const target = data.episodes[at + dir];
    if (target && !target.needUnlock) onSwitch(target.videoId);
  };

  const clock = (seconds: number) => {
    if (!Number.isFinite(seconds)) return '--:--';
    const m = Math.floor(seconds / 60);
    return `${m}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
  };

  const volumePercent = Math.round(volume * 100);
  const prevEpisode = data.episodes.find((e) => e.index === data.index - 1);
  const nextEpisode = data.episodes.find((e) => e.index === data.index + 1);

  // 全屏走 api.setFullScreen：桌面壳会同时把窗口切进系统级全屏（去边框铺满显示器），
  // 只调元素 requestFullscreen 的话窗口边框还在，看起来就只是「占满窗体」。
  const applyFullscreen = async (on: boolean) => {
    try {
      await api.setFullScreen(on);
    } catch {
      /* 外壳或浏览器不允许全屏时保持当前状态 */
    }
  };

  const toggleFullscreen = () => applyFullscreen(!fullscreen);

  return (
    <>
      <DanmakuLayer
        videoRef={videoRef}
        videoId={data.videoId}
        items={danmakuItems}
        loading={danmakuLoading}
        error={danmakuError}
        enabled={danmakuOn}
        emojis={emojis}
        self={selfDanmaku}
      />
      <style>{COMMENT_CSS}</style>
      {shortcutHint && <div className="drama-shortcut-hint" role="status">{shortcutHint}</div>}
      <div
        className={`drama-controls${controlsPinned || controlsVisible ? ' show' : ''}`}
      >
        <div
          className="drama-controls-progress"
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            seek(((event.clientX - rect.left) / rect.width) * (total || 0));
          }}
        >
          <i style={{ width: total ? `${(cur / total) * 100}%` : '0%' }} />
        </div>
        {commentOpen && (
          <div className="drama-comment-row" ref={commentRow}>
            <input
              ref={commentInput}
              className="drama-comment-input"
              maxLength={COMMENT_MAX_LENGTH}
              placeholder="发条弹幕…"
              value={commentText}
              onChange={(event) => setCommentText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void submitComment();
                }
              }}
              onBlur={handleCommentBlur}
            />
            <EmojiPicker
              bookId={data.seriesId}
              size={16}
              onPick={appendEmoji}
              getPopupContainer={getPlayerPopupContainer}
            />
            <button
              type="button"
              className="drama-comment-send"
              disabled={commentSending || !commentText.trim()}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void submitComment()}
            >
              {commentSending ? '发送中…' : '发送'}
            </button>
          </div>
        )}
        <div className="drama-controls-bar">
          <button
            className="drama-ctrl"
            title="上一集"
            aria-label="上一集"
            onClick={() => stepEpisode(-1)}
            disabled={!prevEpisode || prevEpisode.needUnlock}
          >
            <StepBackwardOutlined />
          </button>
          <button className="drama-ctrl drama-play" title={playing ? '暂停' : '播放'} onClick={togglePlay}>
            {playing ? <PauseOutlined /> : <CaretRightOutlined />}
          </button>
          <button
            className="drama-ctrl"
            title="下一集"
            aria-label="下一集"
            onClick={() => stepEpisode(1)}
            disabled={!nextEpisode || nextEpisode.needUnlock}
          >
            <StepForwardOutlined />
          </button>
          <span className="drama-ctrl-time">{clock(cur)} / {clock(total)}</span>
          <div className="drama-ctrl-spacer" />
          <Popover
            title="倍速"
            trigger="click"
            placement="top"
            rootClassName="drama-player-popover"
            getPopupContainer={getPlayerPopupContainer}
            open={rateOpen}
            onOpenChange={setRateOpen}
            content={(
              <div className="drama-rate-pop">
                {RATES.map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={value === rate ? 'active' : ''}
                    onClick={() => {
                      setRate(value);
                      if (videoRef.current) videoRef.current.playbackRate = value;
                      setRateOpen(false);
                    }}
                  >
                    {value}x
                  </button>
                ))}
              </div>
            )}
          >
            <button className="drama-ctrl" title={`倍速 ${rate}x`}>
              {rate}x
            </button>
          </Popover>
          <Popover
            title="画面比例"
            trigger="click"
            placement="top"
            rootClassName="drama-player-popover"
            getPopupContainer={getPlayerPopupContainer}
            open={ratioOpen}
            onOpenChange={setRatioOpen}
            content={(
              <div className="drama-res-pop">
                {RATIOS.map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={value === ratio ? 'active' : ''}
                    onClick={() => applyRatio(value)}
                  >
                    <span>{RATIO_LABEL[value]}</span>
                  </button>
                ))}
              </div>
            )}
          >
            <button
              className={`drama-ctrl${ratio !== 'contain' ? ' active' : ''}`}
              title={`画面比例：${RATIO_LABEL[ratio]}`}
              aria-label="画面比例"
            >
              <SwapOutlined />
            </button>
          </Popover>
          <Popover
            title="分辨率"
            trigger="click"
            placement="top"
            rootClassName="drama-player-popover"
            getPopupContainer={getPlayerPopupContainer}
            open={resOpen}
            onOpenChange={setResOpen}
            content={(
              <div className="drama-res-pop">
                {RESOLUTIONS.map((resolution) => (
                  <button
                    key={resolution}
                    type="button"
                    className={resolution === '自动' ? 'active' : ''}
                    disabled={resolution !== '自动'}
                  >
                    <span>{resolution}</span>
                    {resolution !== '自动' && <em>暂未提供</em>}
                  </button>
                ))}
                <p>网关暂未提供，自动为当前片源</p>
              </div>
            )}
          >
            <button className="drama-ctrl drama-ctrl-text" title="分辨率：自动（当前片源）">
              自动
            </button>
          </Popover>
          <button
            className={`drama-ctrl${danmakuOn ? ' active' : ''}`}
            title={danmakuOn ? '关闭弹幕' : '打开弹幕'}
            aria-label={danmakuOn ? '关闭弹幕' : '打开弹幕'}
            aria-pressed={danmakuOn}
            onClick={() => setDanmakuOn((value) => !value)}
          >
            <CommentOutlined />
          </button>
          <button
            className={`drama-ctrl${commentOpen ? ' active' : ''}`}
            title={user ? '发弹幕' : '登录后可发弹幕'}
            aria-label="发弹幕"
            aria-pressed={commentOpen}
            disabled={!user}
            onClick={() => setCommentOpen((value) => !value)}
          >
            <MessageOutlined />
          </button>
          <Popover
            title="音量"
            trigger="click"
            placement="top"
            rootClassName="drama-player-popover"
            getPopupContainer={getPlayerPopupContainer}
            open={volumeOpen}
            onOpenChange={setVolumeOpen}
            content={(
              <div className="drama-volume-pop">
                <div className="drama-volume-head">
                  <span>{volumePercent}%</span>
                  <button
                    type="button"
                    onClick={() => setVolumeValue(volumePercent > 0 ? 0 : lastAudible.current * 100 || 100)}
                  >
                    {volumePercent > 0 ? '静音' : '取消静音'}
                  </button>
                </div>
                <Slider
                  min={0}
                  max={100}
                  value={volumePercent}
                  onChange={setVolumeValue}
                  tooltip={{ formatter: (value) => `${value ?? 0}%` }}
                />
              </div>
            )}
          >
            <button
              className="drama-ctrl"
              title={volumePercent > 0 ? `音量 ${volumePercent}%（点击调节）` : '已静音（点击调节）'}
              aria-label="音量"
            >
              {volumePercent > 0 ? <SoundOutlined /> : <MutedOutlined />}
            </button>
          </Popover>
          <button
            className={`drama-ctrl${portrait ? ' active' : ''}`}
            title={portrait ? '恢复横屏比例' : '竖屏 9:16'}
            aria-label={portrait ? '恢复横屏比例' : '竖屏 9:16'}
            aria-pressed={portrait}
            onClick={onTogglePortrait}
          >
            <MobileOutlined />
          </button>
          <button
            className="drama-ctrl"
            title={fullscreen ? '退出全屏' : '全屏'}
            aria-label={fullscreen ? '退出全屏' : '全屏'}
            onClick={() => void toggleFullscreen()}
          >
            {fullscreen ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
          </button>
        </div>
      </div>
    </>
  );
}
