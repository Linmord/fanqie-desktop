import { MinusOutlined, PlusOutlined } from '@ant-design/icons';
import { useReader } from '@/stores/reader';
import {
  AUTO_READ, COMIC_MODES, COMIC_WIDTHS, FONT_SIZE, FONTS, INDENTS, LINE_HEIGHTS,
  PARA_SPACINGS, PAGE_WIDTHS, READING_MODES, THEMES,
} from './options';
import AutoSpeedSlider from './AutoSpeedSlider';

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

/** 漫画只有四样要调：翻页方式、画面宽度、自动速度、主题。字号行距这些对图片没意义 */
function ComicSettings({ canPage }: { canPage: boolean }) {
  const { settings, updateSettings } = useReader();
  return (
    <div className="reader-settings">
      <div className="rs-row">
        <span className="rs-label">翻页</span>
        <Seg
          options={canPage ? COMIC_MODES : COMIC_MODES.filter((m) => m.value === 'vertical')}
          value={settings.comicMode}
          onChange={(comicMode) => updateSettings({ comicMode })}
          disabled={!canPage}
        />
      </div>
      <div className="rs-row">
        <span className="rs-label">宽度</span>
        <Seg options={COMIC_WIDTHS} value={settings.comicWidth} onChange={(comicWidth) => updateSettings({ comicWidth })} />
      </div>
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
      {!canPage && (
        <p className="rs-note">这本书是长条漫，客户端只提供上下阅读</p>
      )}
      <p className="rs-note">自动速度越靠右越慢，{AUTO_READ.min / 1000}–{AUTO_READ.max / 1000} 秒</p>
    </div>
  );
}

/** 「Aa」浮层：翻页方式、字号、行高、段距、缩进、宽度、字体、主题，改动立即生效 */
export default function SettingsPanel({ comic, canPage = true }: { comic?: boolean; canPage?: boolean }) {
  const { settings, updateSettings } = useReader();
  const { fontSize } = settings;

  if (comic) return <ComicSettings canPage={canPage} />;

  return (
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
