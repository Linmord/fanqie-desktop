import type { ComicMode, ComicQuality, ComicViewMode, ReaderFontId, ReaderSettings, ReaderThemeId, ReadingMode } from '@/types';

export const FONT_SIZE = { min: 14, max: 28 };

/** 正文与漫画缩放：0.1–2 倍，按 0.1 步进 */
export const READER_ZOOM = { min: 0.1, max: 2, step: 0.1, fallback: 1 };

export function clampReaderZoom(value: number): number {
  if (!Number.isFinite(value)) return READER_ZOOM.fallback;
  return Math.min(READER_ZOOM.max, Math.max(READER_ZOOM.min, Math.round(value * 100) / 100));
}

export function stepReaderZoom(value: number, delta: number): number {
  return clampReaderZoom(clampReaderZoom(value) + delta);
}

export const READING_MODES: { value: ReadingMode; label: string }[] = [
  { value: 'scroll', label: '滚动' },
  { value: 'page', label: '翻页' },
];

export const LINE_HEIGHTS = [
  { value: 1.6, label: '紧凑' },
  { value: 1.8, label: '标准' },
  { value: 2.1, label: '宽松' },
];

export const PARA_SPACINGS = [
  { value: 0.3, label: '紧凑' },
  { value: 0.6, label: '标准' },
  { value: 1, label: '宽松' },
];

export const INDENTS = [
  { value: 'on', label: '空两字' },
  { value: 'off', label: '顶格' },
];

export const PAGE_WIDTHS = [
  { value: 600, label: '窄' },
  { value: 720, label: '中' },
  { value: 900, label: '宽' },
];

/** 漫画翻页方式。manga 是日漫（从右往左读，手指往右拨翻下一张），normal 是常规（手指往左拨翻下一张） */
export const COMIC_MODES: { value: ComicMode; label: string }[] = [
  { value: 'vertical', label: '上下' },
  { value: 'manga', label: '日漫' },
  { value: 'normal', label: '普通' },
];

/** 漫画画面宽度：0 = 铺满窗口，其余是最大像素宽度 */
export const COMIC_WIDTHS = [
  { value: 0, label: '铺满' },
  { value: 720, label: '中' },
  { value: 900, label: '宽' },
];

/** 自动阅读速度：滑杆给的是「每步停留多久」，毫秒 */
export const AUTO_READ = { min: 800, max: 8000, step: 200, fallback: 3000 };

/**
 * 漫画左右模式往两侧各预备几张。
 *
 * 实测一本漫画一话十来张（微信连三界 9–13 张、晚上才是女孩子 10–20 张），
 * 所以 10 张大致就是「往后一话」的量，也就是设置项能调到的上限。
 * 再往上纯属浪费内存和连接：一张漫画页平均 200KB，一话十来张就几兆。
 * 最小是 1：屏上左右各留一张是翻页动画的前提，再少就没法把"下一页"
 * 滑进来了（只能硬切）。所以「最少」= 左右各一张，滑块到最小也就这个程度。
 * 默认给 1：多数人翻一页看一页，不需要提前备一整话；
 * 真觉得手感跟不上，自己在设置里往上拉。
 */
export const COMIC_PRELOAD = { min: 1, max: 10, step: 1, fallback: 1 };

/**
 * 左右排版一屏看几张。
 *
 * 「自然」是原来那套：每格宽度 = 图片实际宽度，三张紧挨着排，翻一页走一页。
 * 双页 / 三页是固定视野：一屏正好摆下 N 张（按窗口宽度等分），翻一页跳过整屏，
 * 下一屏是 CD-EF 那种翻法。好处是不管图片原始尺寸多奇怪，版面始终是齐的。
 */
export const COMIC_VIEWS: { value: ComicViewMode; label: string; pages: number }[] = [
  { value: 'natural', label: '自然', pages: 1 },
  { value: 'double', label: '双页', pages: 2 },
  { value: 'triple', label: '三页', pages: 3 },
];

/** App 漫画阅读器同样只有两档：原画（picInfos）与流畅 480p（lowPicInfos）。 */
export const COMIC_QUALITY_OPTIONS: { value: ComicQuality; label: string }[] = [
  { value: 'high', label: '原画' },
  { value: 'low', label: '流畅' },
];

export const FONTS: { value: ReaderFontId; label: string; css: string }[] = [
  { value: 'serif', label: '宋体', css: 'var(--font-serif)' },
  { value: 'sans', label: '黑体', css: 'var(--font-sans)' },
  { value: 'kai', label: '楷体', css: "Georgia, 'Kaiti SC', 'STKaiti', 'KaiTi', serif" },
];

/** 导入的字体在设置里记作 custom:<id> */
export const CUSTOM_FONT_PREFIX = 'custom:';

export const customFontId = (font: ReaderFontId) =>
  font.startsWith(CUSTOM_FONT_PREFIX) ? font.slice(CUSTOM_FONT_PREFIX.length) : '';

/** 导入字体注册到 document.fonts 时用的名字 */
export const customFontFace = (id: string) => `fq-font-${id}`;

/** 正文的 font-family。导入的字体还没加载好（或文件已删）时先用宋体，加载好后再换上，排版只变一次 */
export function fontStackOf(font: ReaderFontId, ready: Record<string, true>): string {
  const id = customFontId(font);
  if (id) return ready[id] ? `"${customFontFace(id)}", ${FONTS[0].css}` : FONTS[0].css;
  return FONTS.find((f) => f.value === font)?.css || FONTS[0].css;
}

/** swatch 只用于面板里的色块，正文颜色在 index.css 按 data-reader-theme 定义 */
export const THEMES: { value: ReaderThemeId; label: string; swatch: string }[] = [
  { value: 'auto', label: '跟随应用', swatch: 'linear-gradient(135deg, #FAF9F5 50%, #262624 50%)' },
  { value: 'ivory', label: '象牙', swatch: '#FAF9F5' },
  { value: 'paper', label: '纸张', swatch: '#F0EEE6' },
  { value: 'sepia', label: '羊皮纸', swatch: '#F4ECD8' },
  { value: 'green', label: '护眼绿', swatch: '#CCE8CF' },
  { value: 'mist', label: '雾蓝', swatch: '#DCE4EC' },
  { value: 'night', label: '夜间', swatch: '#262624' },
  { value: 'ink', label: '墨黑', swatch: '#000000' },
];

export const DEFAULT_SETTINGS: ReaderSettings = {
  fontSize: 18,
  lineHeight: 1.8,
  pageWidth: 720,
  theme: 'auto',
  fontFamily: 'serif',
  readingMode: 'scroll',
  paraSpacing: 0.6,
  indent: true,
  readerZoom: READER_ZOOM.fallback,
  comicZoom: READER_ZOOM.fallback,
  followAudio: true,
  followAudioAuto: true,
  comicMode: 'vertical',
  comicWidth: 0,
  autoReadMs: AUTO_READ.fallback,
  comicPreload: COMIC_PRELOAD.fallback,
  comicView: 'natural',
  comicQuality: 'high',
};

/** 老存档没有漫画字段，读回来要补默认值，否则滑杆和模式按钮全是空 */
const clampNum = (v: unknown, min: number, max: number, fallback: number) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
};

const clampZoom = (v: unknown, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? clampReaderZoom(n) : fallback;
};

const pick = <T,>(list: { value: T }[], v: unknown, fallback: T): T =>
  list.some((o) => o.value === v) ? (v as T) : fallback;

/** 兼容旧版设置：旧 theme 是颜色对象、fontFamily 是 CSS 字体名，统一回落到默认值 */
export function normalizeSettings(raw: Partial<Record<keyof ReaderSettings, unknown>> | null | undefined): ReaderSettings {
  const d = DEFAULT_SETTINGS;
  const size = Number(raw?.fontSize);
  const followAudio = typeof raw?.followAudio === 'boolean' ? raw.followAudio : d.followAudio;
  return {
    fontSize: Number.isFinite(size) ? Math.min(FONT_SIZE.max, Math.max(FONT_SIZE.min, Math.round(size))) : d.fontSize,
    lineHeight: pick(LINE_HEIGHTS, raw?.lineHeight, d.lineHeight),
    pageWidth: pick(PAGE_WIDTHS, raw?.pageWidth, d.pageWidth),
    theme: pick(THEMES, raw?.theme, d.theme),
    fontFamily:
      typeof raw?.fontFamily === 'string' && raw.fontFamily.startsWith(CUSTOM_FONT_PREFIX)
        ? (raw.fontFamily as ReaderFontId)
        : pick(FONTS, raw?.fontFamily, d.fontFamily),
    readingMode: pick(READING_MODES, raw?.readingMode, d.readingMode),
    paraSpacing: pick(PARA_SPACINGS, raw?.paraSpacing, d.paraSpacing),
    indent: typeof raw?.indent === 'boolean' ? raw.indent : d.indent,
    readerZoom: clampZoom(raw?.readerZoom, d.readerZoom),
    comicZoom: clampZoom(raw?.comicZoom, d.comicZoom),
    followAudio,
    followAudioAuto: followAudio,
    comicMode: pick(COMIC_MODES, raw?.comicMode, d.comicMode),
    comicWidth: pick(COMIC_WIDTHS, raw?.comicWidth, d.comicWidth),
    autoReadMs: clampNum(raw?.autoReadMs, AUTO_READ.min, AUTO_READ.max, d.autoReadMs),
    comicPreload: clampNum(raw?.comicPreload, COMIC_PRELOAD.min, COMIC_PRELOAD.max, d.comicPreload),
    comicView: pick(COMIC_VIEWS, raw?.comicView, d.comicView),
    comicQuality: raw?.comicQuality === 'low' ? 'low' : d.comicQuality,
  };
}
