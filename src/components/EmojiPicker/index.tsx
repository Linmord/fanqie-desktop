import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Popover } from 'antd';
import { SmileOutlined } from '@ant-design/icons';
import * as api from '@/services/api';

/**
 * 表情包：数据来自 commentEmojis()（与小说段评同一份抖音表情表），token 形如 [笑哭]。
 * dramaEmoticon 走番茄的评论接口，匿名时 info_list 恒为空，不能用作数据源。
 * 接口拿不到（或返回空）时退到本地这 24 个常用表情，按钮不会消失。
 */
export const FALLBACK_EMOJIS: Record<string, string> = {
  '[笑]': '😄',
  '[笑哭]': '😂',
  '[哈哈]': '😆',
  '[偷笑]': '🤭',
  '[呲牙]': '😁',
  '[喜欢]': '😍',
  '[心]': '❤️',
  '[比心]': '🫶',
  '[赞]': '👍',
  '[鼓掌]': '👏',
  '[谢谢]': '🙏',
  '[灵光一闪]': '💡',
  '[酷]': '😎',
  '[哇]': '🤩',
  '[疑问]': '🤔',
  '[吃惊]': '😲',
  '[哭]': '😭',
  '[委屈]': '🥺',
  '[怒]': '😠',
  '[翻白眼]': '🙄',
  '[困]': '😴',
  '[狗头]': '🐶',
  '[玫瑰]': '🌹',
  '[火]': '🔥',
};

const CACHE_TTL = 24 * 60 * 60 * 1000;
/** 退化成内置表情时只存 10 分钟，接口恢复后能尽早换成真表情表 */
const FALLBACK_TTL = 10 * 60 * 1000;
// v2：v1 时期数据源取错（拿到 undefined），缓存里存的是 24 个内置兜底，
// 换键让旧缓存直接失效，否则最长要等 10 分钟才换成真表情表。
const KEY_PREFIX = 'fanqie.drama.emojis.v2.';
const memory = new Map<string, Record<string, string>>();

/** 读表情表：内存 -> localStorage（24h）-> 接口 -> 内置兜底 */
export async function loadEmojiMap(bookId = ''): Promise<Record<string, string>> {
  const key = KEY_PREFIX + (bookId || 'default');
  const cached = memory.get(key);
  if (cached) return cached;
  try {
    const raw = JSON.parse(localStorage.getItem(key) || 'null') as
      | { at?: number; emojis?: Record<string, string>; fallback?: boolean }
      | null;
    const ttl = raw?.fallback ? FALLBACK_TTL : CACHE_TTL;
    if (raw?.emojis && typeof raw.at === 'number' && Date.now() - raw.at < ttl
      && Object.keys(raw.emojis).length > 0) {
      memory.set(key, raw.emojis);
      return raw.emojis;
    }
  } catch {
    /* 缓存坏了就重新取，不影响显示 */
  }
  let emojis: Record<string, string> = {};
  try {
    const res = await api.commentEmojis();
    // commentEmojis 直接回「token -> 图片地址」的映射表；老版本包过一层 { emojis }，
    // 两种形状都认，否则拿到的是 undefined，界面永远只剩内置那 24 个。
    const body = res && typeof res === 'object' ? res as Record<string, unknown> : undefined;
    const nested = body && typeof body.emojis === 'object' && body.emojis ? body.emojis : undefined;
    const raw = nested ?? body;
    if (raw && typeof raw === 'object') {
      for (const [token, url] of Object.entries(raw)) {
        if (typeof token === 'string' && typeof url === 'string' && url) emojis[token] = url;
      }
    }
  } catch {
    emojis = {};
  }
  const fallback = Object.keys(emojis).length === 0;
  if (fallback) emojis = FALLBACK_EMOJIS;
  memory.set(key, emojis);
  try {
    localStorage.setItem(key, JSON.stringify({ at: Date.now(), emojis, fallback }));
  } catch {
    /* 存不下不影响本次使用 */
  }
  return emojis;
}

interface Props {
  /** 选中一个 token，如 [笑哭] */
  onPick: (token: string) => void;
  /** 表情包按书取，短剧里传 seriesId 也能降级到内置表情 */
  bookId?: string;
  className?: string;
  title?: string;
  /** 播放器全屏时把弹层挂到播放器里，否则会被全屏元素盖住 */
  getPopupContainer?: () => HTMLElement;
  /** 自定义触发按钮内容；不传就是一个笑脸图标按钮 */
  children?: ReactNode;
  /** 触发按钮里图标的字号，默认 18；播放器控制条这类紧凑场景传 16 */
  size?: number;
}

export default function EmojiPicker({
  onPick, bookId = '', className = '', title = '表情', getPopupContainer, children, size = 18,
}: Props) {
  const [open, setOpen] = useState(false);
  const [emojis, setEmojis] = useState<Record<string, string>>(FALLBACK_EMOJIS);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    void loadEmojiMap(bookId).then((map) => {
      if (alive && Object.keys(map).length) setEmojis(map);
    }).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [open, bookId]);

  const tokens = useMemo(() => Object.keys(emojis), [emojis]);

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger="click"
      placement="topRight"
      arrow={false}
      rootClassName="emoji-picker-pop"
      getPopupContainer={getPopupContainer}
      content={(
        <div className="emoji-picker">
          {tokens.map((token) => {
            const value = emojis[token];
            const isImage = /^(https?:)?\/\//i.test(value) || value.startsWith('/') || value.startsWith('data:');
            return (
              <button
                key={token}
                type="button"
                className="emoji-picker-cell"
                title={token}
                onClick={() => {
                  onPick(token);
                  setOpen(false);
                }}
              >
                {isImage
                  ? <img src={value} alt={token} referrerPolicy="no-referrer" loading="lazy" />
                  : <span>{value}</span>}
              </button>
            );
          })}
        </div>
      )}
    >
      {children ?? (
        <button
          type="button"
          className={`emoji-picker-trigger${className ? ' ' + className : ''}`}
          title={title}
          aria-label={title}
        >
          <SmileOutlined style={{ fontSize: size }} />
        </button>
      )}
    </Popover>
  );
}
