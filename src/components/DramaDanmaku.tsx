import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { FALLBACK_EMOJIS, loadEmojiMap } from '@/components/EmojiPicker';
import * as api from '@/services/api';

export const DANMAKU_TRAVEL_MS = 8000;
export const DANMAKU_LANES = 6;

export type DanmakuItem = {
  id: string;
  time: number;
  text: string;
  color: string;
};

type ActiveDanmaku = DanmakuItem & {
  key: string;
  lane: number;
};

/**
 * 弹幕层只关心「时间轴」：主播放器的 DramaMediaElement 和页内浮窗的 <video> 都能满足。
 * 抽成最小接口后，页内画中画可以用自己那个独立 video 元素驱动同一套弹幕逻辑。
 */
export interface DanmakuClock {
  readonly currentTime: number;
  readonly paused: boolean;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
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

export function normalizeDanmaku(raw: unknown): DanmakuItem[] {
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

/** 弹幕数据流：主播放器与页内浮窗共用（同一接口、同一套归一化与表情表）。 */
export function useDramaDanmaku(opts: {
  videoId: string;
  seriesId: string;
  durationSeconds?: number;
}) {
  const [items, setItems] = useState<DanmakuItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [emojis, setEmojis] = useState<Record<string, string>>(FALLBACK_EMOJIS);
  const videoId = opts.videoId || '';
  const seriesId = opts.seriesId || '';
  const duration = Math.max(0, Math.round(opts.durationSeconds || 0));

  useEffect(() => {
    if (!videoId) {
      setItems([]);
      setLoading(true);
      setError(false);
      return undefined;
    }
    let alive = true;
    setItems([]);
    setLoading(true);
    setError(false);
    api
      .dramaDanmaku(videoId, seriesId, 0, duration)
      .then((res) => {
        if (alive) setItems(normalizeDanmaku(res?.items));
      })
      .catch(() => {
        if (!alive) return;
        setItems([]);
        setError(true);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [videoId, seriesId, duration]);

  useEffect(() => {
    if (!seriesId) return undefined;
    let alive = true;
    void loadEmojiMap(seriesId)
      .then((map) => {
        if (alive && Object.keys(map).length) setEmojis(map);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [seriesId]);

  return { items, loading, error, emojis };
}

/**
 * 滚动弹幕层。`clockRef` 提供时间轴（任意 video / 播放器实现），
 * `travelPx` 用于小窗：把滚动距离从「视口宽」改成「浮窗宽」，否则字一进入就飞出可见区域。
 */
export function DanmakuLayer({
  clockRef,
  clockKey = 0,
  videoId,
  items,
  loading,
  error,
  enabled,
  emojis,
  self,
  className = '',
  travelPx,
  timeOffsetSeconds = 0,
}: {
  clockRef: RefObject<DanmakuClock | null>;
  /** 播放器被重建（换集/重开浮窗）时递增：即使是同一集也要重新挂事件，否则监听留在旧元素上 */
  clockKey?: number;
  videoId: string;
  items: DanmakuItem[];
  loading: boolean;
  error: boolean;
  enabled: boolean;
  emojis: Record<string, string>;
  /** 自己刚发的一条：不等下一次拉取，立刻上屏 */
  self: { key: number; text: string } | null;
  className?: string;
  /** 小窗滚动距离（px）：不传则沿用全局 keyframes 的视口宽 */
  travelPx?: number;
  /** 时间轴偏移（秒）：全剧模式 video.currentTime 是全剧全局秒，弹幕按集内时间轴，需传 -该集全局起点 */
  timeOffsetSeconds?: number;
}) {
  const timeOffsetRef = useRef(timeOffsetSeconds || 0);
  timeOffsetRef.current = timeOffsetSeconds || 0;
  const clockNow = (el: DanmakuClock) => {
    const raw = Number.isFinite(el.currentTime) ? el.currentTime : 0;
    return raw + timeOffsetRef.current;
  };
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
        time: clockRef.current ? clockNow(clockRef.current) : 0,
        text: self.text,
        color: '#fff',
        key: `self-${self.key}-${seq.current++}`,
        lane: lane.current++ % DANMAKU_LANES,
      },
    ]);
  }, [self, enabled, clockRef]);

  useEffect(() => {
    if (!enabled) {
      setActive([]);
      setPlaying(false);
      return undefined;
    }
    const el = clockRef.current;
    if (!el) return undefined;

    let raf = 0;
    setActive([]);
    recentText.current.clear();
    setPlaying(!el.paused);
    lastTime.current = clockNow(el) > 0 ? clockNow(el) - 0.25 : -0.001;

    const add = (item: DanmakuItem) => {
      const nowEl = clockRef.current;
      const now = nowEl ? clockNow(nowEl) : item.time;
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
      const now = clockNow(el);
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
      lastTime.current = Math.max(-0.001, clockNow(el) - 0.25);
    };
    const onSeeked = () => {
      setActive([]);
      recentText.current.clear();
      lastTime.current = clockNow(el) > 0 ? clockNow(el) - 0.25 : -0.001;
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
  }, [enabled, items, videoId, clockRef, clockKey]);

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
      return undefined;
    }
    // 空列表是最吵的那条：一集只出现一次，之后不再打扰
    const once = message === '暂无弹幕';
    if (once) {
      if (emptyHintShown.current) return undefined;
      emptyHintShown.current = true;
    }
    setHint(message);
    const timer = window.setTimeout(() => setHint(''), once ? 2500 : 3000);
    return () => window.clearTimeout(timer);
  }, [enabled, message, videoId]);

  if (!enabled) return null;
  const hintTTL = message === '暂无弹幕' ? '2500ms' : '3000ms';

  return (
    <div
      className={`drama-danmaku-layer${playing ? '' : ' paused'}${className ? ` ${className}` : ''}`}
      aria-hidden
      style={travelPx && travelPx > 0 ? ({ '--danmaku-travel': `${Math.round(travelPx)}px` } as CSSProperties) : undefined}
    >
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
