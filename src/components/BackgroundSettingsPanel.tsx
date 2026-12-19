import { useRef, type ChangeEvent } from 'react';
import { App as AntApp, ConfigProvider, Slider } from 'antd';
import { DeleteOutlined, ReloadOutlined, UploadOutlined } from '@ant-design/icons';
import { BACKGROUND_MOTIONS, type BackgroundMotion } from '@/services/backgroundLogic';
import { useBackground } from '@/stores/background';
import { useTheme } from '@/stores/theme';
import { useReader } from '@/stores/reader';
import { readerAntdTheme, readerThemeVars } from '@/components/Reader/readerTheme';

export default function BackgroundSettingsPanel() {
  const { message } = AntApp.useApp();
  const fileRef = useRef<HTMLInputElement>(null);
  const imageUrl = useBackground((s) => s.imageUrl);
  const imageName = useBackground((s) => s.imageName);
  const blur = useBackground((s) => s.blur);
  const opacity = useBackground((s) => s.opacity);
  const fit = useBackground((s) => s.fit);
  const motion = useBackground((s) => s.motion);
  const speed = useBackground((s) => s.speed);
  const dim = useBackground((s) => s.dim);
  const busy = useBackground((s) => s.busy);
  const imageReady = useBackground((s) => s.imageReady);
  const error = useBackground((s) => s.error);
  const update = useBackground((s) => s.update);
  const readerTheme = useReader((s) => s.settings.theme);
  const appDark = useTheme((s) => s.dark);
  const themeVars = readerThemeVars(readerTheme, appDark);
  const antdTheme = readerAntdTheme(themeVars);

  const chooseFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const ok = await useBackground.getState().selectImage(file);
    if (ok) message.success('背景图片已压缩、保存并应用到全局');
    else message.error(useBackground.getState().error || '背景图片保存失败');
  };

  const opacityPercent = Math.round(opacity * 100);
  const dimPercent = Math.round(dim * 100);
  const motionLabel = BACKGROUND_MOTIONS.find((item) => item.value === motion)?.label || '关闭';

  return (
    <ConfigProvider theme={antdTheme}>
      <section
        className="settings-section background-settings"
        style={themeVars}
        data-background-panel
        aria-busy={busy}
      >
        <h2 className="settings-section-title">背景</h2>
        <p className="settings-hint">本地图片仅保存在本机，可选择铺满或适应窗口。</p>
        <div className="background-settings-layout">
          <div
            className="background-preview-card"
            data-background-preview
            data-preview-load-state={imageReady ? 'loaded' : imageUrl ? 'loading' : 'empty'}
          >
            {imageUrl ? (
              <img
                className="background-preview-image"
                data-background-preview-image
                src={imageUrl}
                alt="背景预览"
                draggable={false}
                onLoad={() => useBackground.getState().markImageReady()}
                onError={() => useBackground.getState().reportImageError('背景预览加载失败，请重新选择图片')}
                style={{
                  objectFit: fit === 'cover' ? 'cover' : 'contain',
                  inset: fit === 'cover' ? '-8%' : '8px',
                  width: fit === 'cover' ? '116%' : 'calc(100% - 16px)',
                  height: fit === 'cover' ? '116%' : 'calc(100% - 16px)',
                  opacity: Math.max(0.72, opacity),
                  filter: blur > 0 ? `blur(${Math.min(blur, 16)}px)` : 'none',
                }}
              />
            ) : (
              <span>尚未选择背景图片</span>
            )}
            <em data-background-preview-status>
              {busy
                ? '正在处理图片…'
                : imageUrl
                  ? imageReady
                    ? `已加载 · ${imageName}`
                    : `正在载入预览 · ${imageName}`
                  : imageName || 'PNG · JPG · WebP · 12MB'}
            </em>
          </div>
          <div className="background-settings-controls">
            <div className="background-pick-row">
              <input
                ref={fileRef}
                className="background-file-input"
                type="file"
                accept="image/jpeg,image/png,image/webp,image/avif"
                data-background-file
                onChange={(event) => void chooseFile(event)}
              />
              <button
                type="button"
                className="btn-primary"
                disabled={busy}
                onClick={() => fileRef.current?.click()}
                data-background-pick
              >
                <UploadOutlined /> {busy ? '正在处理…' : imageUrl ? '更换图片' : '选择本地图片'}
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={busy || !imageUrl}
                onClick={() => void useBackground.getState().removeImage()}
              >
                <DeleteOutlined /> 移除图片
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() => void useBackground.getState().reset()}
                data-background-reset
              >
                <ReloadOutlined /> 重置背景
              </button>
            </div>

            <div className="background-control-row">
              <span className="settings-label">模糊</span>
              <div className="background-slider-wrap" data-control="blur">
                <Slider
                  min={0}
                  max={24}
                  step={1}
                  value={blur}
                  disabled={!imageUrl}
                  aria-label="背景模糊"
                  tooltip={{ formatter: (value) => `${value ?? 0}px` }}
                  onChange={(value) => update({ blur: Number(value) })}
                />
                <span className="background-control-value">{blur}px</span>
              </div>
            </div>
            <div className="background-control-row">
              <span className="settings-label">透明度</span>
              <div className="background-slider-wrap" data-control="opacity">
                <Slider
                  min={5}
                  max={100}
                  step={1}
                  value={opacityPercent}
                  disabled={!imageUrl}
                  aria-label="背景透明度"
                  tooltip={{ formatter: (value) => `${value ?? 0}%` }}
                  onChange={(value) => update({ opacity: Number(value) / 100 })}
                />
                <span className="background-control-value">{opacityPercent}%</span>
              </div>
            </div>
            <div className="background-control-row">
              <span className="settings-label">遮罩</span>
              <div className="background-slider-wrap" data-control="dim">
                <Slider
                  min={0}
                  max={70}
                  step={1}
                  value={dimPercent}
                  disabled={!imageUrl}
                  aria-label="背景可读性遮罩"
                  tooltip={{ formatter: (value) => `${value ?? 0}%` }}
                  onChange={(value) => update({ dim: Number(value) / 100 })}
                />
                <span className="background-control-value">{dimPercent}%</span>
              </div>
            </div>
            <div className="background-option-row">
              <span className="settings-label">适配</span>
              <div className="background-seg" role="radiogroup" aria-label="背景图片适配">
                {([
                  ['cover', '铺满'],
                  ['contain', '适应'],
                ] as const).map(([value, label]) => (
                  <button
                    type="button"
                    key={value}
                    role="radio"
                    aria-checked={fit === value}
                    className={fit === value ? 'active' : ''}
                    data-fit-option={value}
                    onClick={() => update({ fit: value })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <details className="settings-disclosure">
              <summary>
                <span>鼠标动效</span>
                <em>{motionLabel}</em>
              </summary>
              <div className="settings-disclosure-body">
                <div className="background-option-row background-motion-row">
                  <span className="settings-label">效果</span>
                  <div className="background-seg" role="radiogroup" aria-label="背景鼠标动效">
                    {BACKGROUND_MOTIONS.map((item) => (
                      <button
                        type="button"
                        key={item.value}
                        role="radio"
                        aria-checked={motion === item.value}
                        className={motion === item.value ? 'active' : ''}
                        data-motion-option={item.value}
                        title={item.hint}
                        onClick={() => update({ motion: item.value as BackgroundMotion })}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="background-control-row">
                  <span className="settings-label">响应速度</span>
                  <div className="background-slider-wrap" data-control="speed">
                    <Slider
                      min={25}
                      max={200}
                      step={5}
                      value={Math.round(speed * 100)}
                      disabled={!imageUrl || motion === 'none'}
                      aria-label="背景鼠标响应速度"
                      tooltip={{ formatter: (value) => `${((value ?? 25) / 100).toFixed(2)}x` }}
                      onChange={(value) => update({ speed: Number(value) / 100 })}
                    />
                    <span className="background-control-value">{speed.toFixed(2)}x</span>
                  </div>
                </div>
              </div>
            </details>
            {error && <p className="background-settings-error" role="alert" data-background-error>{error}</p>}
            <p className="background-readable-tip">
              可读性优先：遮罩使用当前主题底色，深浅主题下文字、卡片、字幕与进度控件保持清晰对比。
            </p>
          </div>
        </div>
      </section>
    </ConfigProvider>
  );
}
