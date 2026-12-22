import { useEffect, useMemo } from 'react';
import { App as AntApp, ConfigProvider, Slider } from 'antd';
import { CloseOutlined, MinusOutlined, PlusOutlined } from '@ant-design/icons';
import { useReader } from '@/stores/reader';
import { useFonts } from '@/stores/fonts';
import { useTheme } from '@/stores/theme';
import type { ReaderFontId } from '@/types';
import {
  COMIC_MODES, COMIC_PRELOAD, COMIC_QUALITY_OPTIONS, COMIC_VIEWS, COMIC_WIDTHS, CUSTOM_FONT_PREFIX, FONT_SIZE, FONTS, INDENTS,
  LINE_HEIGHTS, PARA_SPACINGS, PAGE_WIDTHS, READER_ZOOM, READING_MODES, THEMES,
  clampReaderZoom, stepReaderZoom,
} from './options';
import AutoSpeedSlider from './AutoSpeedSlider';
import { readerAntdTheme, readerThemeVars } from './readerTheme';

function Seg<T extends string | number>({ options, value, onChange, disabled }: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className={`rs-seg${disabled ? ' disabled' : ''}`}>
      {options.map((o) => (
        <button key={o.value} className={o.value === value ? 'active' : ''} disabled={disabled} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

function ZoomControl({ comic = false }: { comic?: boolean }) {
  const { settings, updateSettings } = useReader();
  const zoomKey = comic ? 'comicZoom' : 'readerZoom';
  const zoom = clampReaderZoom(settings[zoomKey]);
  const percent = Math.round(zoom * 100);
  const setZoom = (value: number) => {
    void updateSettings({ [zoomKey]: clampReaderZoom(value) });
  };
  const resetZoom = () => {
    void updateSettings(comic
      ? { comicZoom: READER_ZOOM.fallback, comicWidth: 0 }
      : { readerZoom: READER_ZOOM.fallback });
  };
  return (
    <div className="rs-row rs-zoom-row">
      <span className="rs-label">缩放</span>
      <div className="rs-zoom">
        <div className="rs-stepper">
          <button
            aria-label="缩小"
            disabled={zoom <= READER_ZOOM.min}
            onClick={() => setZoom(stepReaderZoom(zoom, -READER_ZOOM.step))}
          >
            <MinusOutlined />
          </button>
          <span className="rs-value" data-reader-zoom-value>{percent}%</span>
          <button
            aria-label="放大"
            disabled={zoom >= READER_ZOOM.max}
            onClick={() => setZoom(stepReaderZoom(zoom, READER_ZOOM.step))}
          >
            <PlusOutlined />
          </button>
        </div>
        <button
          type="button"
          className="rs-zoom-reset"
          title={comic ? '恢复铺满宽度与 100% 缩放' : '恢复 100% 缩放'}
          onClick={resetZoom}
        >
          {comic ? '适合宽度' : '恢复默认'}
        </button>
        <Slider
          className="rs-zoom-slider"
          min={Math.round(READER_ZOOM.min * 100)}
          max={Math.round(READER_ZOOM.max * 100)}
          step={Math.round(READER_ZOOM.step * 100)}
          value={percent}
          aria-label="缩放滑块"
          tooltip={{ formatter: (value) => `${value ?? 0}%` }}
          onChange={(value) => setZoom(Number(value) / 100)}
        />
      </div>
    </div>
  );
}

/** 漫画只有这几样要调：翻页方式、画面宽度、画质、自动速度、预载、主题。字号行距这些对图片没意义 */
function ComicSettings({ canPage }: { canPage: boolean }) {
  const { settings, updateSettings } = useReader();
  return (
    <div className="reader-settings">
      <div className="rs-row">
        <span className="rs-label">画质</span>
        <Seg
          options={COMIC_QUALITY_OPTIONS}
          value={settings.comicQuality}
          onChange={(comicQuality) => updateSettings({ comicQuality })}
        />
      </div>
      <div className="rs-row">
        <span className="rs-label">翻页</span>
        <Seg
          options={canPage ? COMIC_MODES : COMIC_MODES.filter((m) => m.value === 'vertical')}
          value={settings.comicMode}
          onChange={(comicMode) => updateSettings({ comicMode })}
          disabled={!canPage}
        />
      </div>
      {/* 左右排版一屏一图、宽度由画面的高决定，调这里没有效果，索性禁掉（长条漫仍可调） */}
      <div className="rs-row">
        <span className="rs-label">宽度</span>
        <Seg
          options={COMIC_WIDTHS}
          value={settings.comicWidth}
          onChange={(comicWidth) => updateSettings({ comicWidth })}
          disabled={canPage && settings.comicMode !== 'vertical'}
        />
      </div>
      <ZoomControl comic />
      <div className="rs-row">
        <span className="rs-label">自动速度</span>
        <AutoSpeedSlider value={settings.autoReadMs} onChange={(autoReadMs) => updateSettings({ autoReadMs })} />
      </div>
      {/* 视野：自然跟手一张一张走；双页/三页固定一屏看几张，一翻整屏跳过去 */}
      <div className="rs-row">
        <span className="rs-label">视野</span>
        <Seg
          options={COMIC_VIEWS}
          value={settings.comicView}
          onChange={(comicView) => updateSettings({ comicView })}
          disabled={!canPage || settings.comicMode === 'vertical'}
        />
      </div>
      {/* 左右模式往前预备几张。调大滑得快也不会见白，代价是多占内存和带宽 */}
      <div className="rs-row">
        <span className="rs-label">预载</span>
        <div className="auto-speed">
          <Slider
            className="auto-speed-slider"
            min={COMIC_PRELOAD.min}
            max={COMIC_PRELOAD.max}
            step={COMIC_PRELOAD.step}
            value={settings.comicPreload}
            disabled={!canPage}
            tooltip={{ open: false }}
            onChange={(v) => updateSettings({ comicPreload: v as number })}
          />
          <span className="auto-speed-value">{settings.comicPreload} 张</span>
        </div>
      </div>
      <div className="rs-row">
        <span className="rs-label">主题</span>
        <div className="rs-themes">
          {THEMES.map((t) => (
            <button
              key={t.value}
              className={`rs-theme${t.value === settings.theme ? ' active' : ''}`}
              onClick={() => updateSettings({ theme: t.value })}
            >
              <span className="rs-swatch" style={{ background: t.swatch }} />
              <span className="rs-theme-name">{t.label}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** 「Aa」浮层：翻页方式、字号、行高、段距、缩进、宽度、字体、主题，改动立即生效 */
export default function SettingsPanel({ comic, canPage = true }: { comic?: boolean; canPage?: boolean }) {
  const { message } = AntApp.useApp();
  const { settings, updateSettings } = useReader();
  const readerTheme = useReader((s) => s.settings.theme);
  const appDark = useTheme((s) => s.dark);
  const themeVars = useMemo(() => readerThemeVars(readerTheme, appDark), [readerTheme, appDark]);
  const antdReaderTheme = useMemo(() => readerAntdTheme(themeVars), [themeVars]);
  const { fontSize } = settings;
  const fonts = useFonts();

  useEffect(() => {
    useFonts.getState().load().catch(() => {});
  }, []);

  const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

  // 先把字体读进来，确认能用再切过去，坏文件不会让正文闪一下又退回宋体
  const pickFont = async (id: string) => {
    const value: ReaderFontId = `${CUSTOM_FONT_PREFIX}${id}`;
    await fonts.ensure(value);
    if (useFonts.getState().ready[id]) updateSettings({ fontFamily: value });
    else message.error('这个字体文件无法使用，换一个试试');
  };

  const importFont = async () => {
    try {
      const font = await fonts.importFont();
      if (font) await pickFont(font.id);
    } catch (e) {
      message.error(errText(e));
    }
  };

  const removeFont = async (id: string) => {
    if (settings.fontFamily === `${CUSTOM_FONT_PREFIX}${id}`) updateSettings({ fontFamily: 'serif' });
    await fonts.remove(id).catch((e) => message.error(errText(e)));
  };

  if (comic) {
    return (
      <ConfigProvider theme={antdReaderTheme}>
        <ComicSettings canPage={canPage} />
      </ConfigProvider>
    );
  }

  const panel = (
    <div className="reader-settings">
      <div className="rs-row">
        <span className="rs-label">翻页</span>
        <Seg options={READING_MODES} value={settings.readingMode} onChange={(readingMode) => updateSettings({ readingMode })} />
      </div>
      <div className="rs-row">
        <span className="rs-label">字号</span>
        <div className="rs-stepper">
          <button disabled={fontSize <= FONT_SIZE.min} onClick={() => updateSettings({ fontSize: fontSize - 1 })}>
            <MinusOutlined />
          </button>
          <span className="rs-value">{fontSize}</span>
          <button disabled={fontSize >= FONT_SIZE.max} onClick={() => updateSettings({ fontSize: fontSize + 1 })}>
            <PlusOutlined />
          </button>
        </div>
      </div>
      <ZoomControl />
      <div className="rs-row">
        <span
          className="rs-label"
          style={{ width: 52 }}
          title="自动：操作时暂停跟随，停手后回到听书位置；不跟随：只高亮，不翻正文"
        >
          听书跟随
        </span>
        <Seg
          options={[
            { value: 'auto', label: '自动' },
            { value: 'off', label: '不跟随' },
          ]}
          value={settings.followAudio ? 'auto' : 'off'}
          onChange={(v) => updateSettings({ followAudio: v !== 'off', followAudioAuto: v !== 'off' })}
        />
      </div>
      <div className="rs-row">
        <span className="rs-label">行距</span>
        <Seg options={LINE_HEIGHTS} value={settings.lineHeight} onChange={(lineHeight) => updateSettings({ lineHeight })} />
      </div>
      <div className="rs-row">
        <span className="rs-label">段距</span>
        <Seg options={PARA_SPACINGS} value={settings.paraSpacing} onChange={(paraSpacing) => updateSettings({ paraSpacing })} />
      </div>
      <div className="rs-row">
        <span className="rs-label">缩进</span>
        <Seg
          options={INDENTS}
          value={settings.indent ? 'on' : 'off'}
          onChange={(v) => updateSettings({ indent: v === 'on' })}
        />
      </div>
      <div className="rs-row">
        <span className="rs-label">宽度</span>
        <Seg options={PAGE_WIDTHS} value={settings.pageWidth} onChange={(pageWidth) => updateSettings({ pageWidth })} />
      </div>
      <div className="rs-row">
        <span className="rs-label">字体</span>
        <Seg options={FONTS} value={settings.fontFamily} onChange={(fontFamily) => updateSettings({ fontFamily })} />
      </div>
      <div className="rs-row">
        <span className="rs-label" />
        <div className="rs-fonts">
          {fonts.list.map((f) => (
            <span key={f.id} className={`rs-font${settings.fontFamily === `${CUSTOM_FONT_PREFIX}${f.id}` ? ' active' : ''}`}>
              <button className="rs-font-name" title={f.name} onClick={() => pickFont(f.id)}>
                {f.name}
              </button>
              <button className="rs-font-del" title="删除这个字体" onClick={() => removeFont(f.id)}>
                <CloseOutlined />
              </button>
            </span>
          ))}
          <button className="rs-font-add" onClick={importFont}>
            <PlusOutlined /> 导入字体
          </button>
        </div>
      </div>
      {/* 小说也能自动阅读了，速度这里给一个入口，和浮条上的滑杆是同一个值 */}
      <div className="rs-row">
        <span className="rs-label">自动速度</span>
        <AutoSpeedSlider value={settings.autoReadMs} onChange={(autoReadMs) => updateSettings({ autoReadMs })} />
      </div>
      <div className="rs-row">
        <span className="rs-label">主题</span>
        <div className="rs-themes">
          {THEMES.map((t) => (
            <button
              key={t.value}
              className={`rs-theme${t.value === settings.theme ? ' active' : ''}`}
              onClick={() => updateSettings({ theme: t.value })}
            >
              <span className="rs-swatch" style={{ background: t.swatch }} />
              <span className="rs-theme-name">{t.label}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );

  return <ConfigProvider theme={antdReaderTheme}>{panel}</ConfigProvider>;
}
