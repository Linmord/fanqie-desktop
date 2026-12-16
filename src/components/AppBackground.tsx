import { useEffect, useRef, useState } from 'react';
import {
  backgroundPointerResponse,
  backgroundShouldAnimate,
  type BackgroundFit,
} from '@/services/backgroundLogic';
import { useBackground } from '@/stores/background';

async function bakeBackgroundImage(imageUrl: string, blur: number, fit: BackgroundFit): Promise<string> {
  const img = new Image();
  img.decoding = 'async';
  img.src = imageUrl;
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('背景图片解码失败'));
  });
  if (!img.naturalWidth || !img.naturalHeight) throw new Error('背景图片尺寸无效');

  const viewportW = Math.max(320, window.innerWidth || 1280);
  const viewportH = Math.max(240, window.innerHeight || 820);
  const density = Math.min(
    Math.max(window.devicePixelRatio || 1, 0.75),
    1.25,
    1600 / viewportW,
    1000 / viewportH,
  );
  const width = Math.max(320, Math.round(viewportW * density));
  const height = Math.max(200, Math.round(viewportH * density));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('当前环境无法预处理背景图片');

  const cssBlur = Math.max(0, Math.min(24, Number(blur) || 0));
  const blurPx = cssBlur * density;
  if (cssBlur > 0 && 'filter' in context) context.filter = `blur(${blurPx}px)`;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';

  const sourceW = img.naturalWidth;
  const sourceH = img.naturalHeight;
  if (fit === 'contain') {
    const scale = Math.min(width / sourceW, height / sourceH);
    const drawW = sourceW * scale;
    const drawH = sourceH * scale;
    context.drawImage(img, (width - drawW) / 2, (height - drawH) / 2, drawW, drawH);
  } else {
    const pad = Math.ceil(blurPx * 2) + 2;
    const scale = Math.max((width + pad * 2) / sourceW, (height + pad * 2) / sourceH);
    const drawW = sourceW * scale;
    const drawH = sourceH * scale;
    context.drawImage(img, (width - drawW) / 2, (height - drawH) / 2, drawW, drawH);
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((value) => {
      if (value && value.size > 0) resolve(value);
      else reject(new Error('背景预处理失败'));
    }, 'image/webp', 0.86);
  });
  return URL.createObjectURL(blob);
}

export default function AppBackground() {
  const imageUrl = useBackground((s) => s.imageUrl);
  const imageReady = useBackground((s) => s.imageReady);
  const blur = useBackground((s) => s.blur);
  const opacity = useBackground((s) => s.opacity);
  const fit = useBackground((s) => s.fit);
  const motion = useBackground((s) => s.motion);
  const speed = useBackground((s) => s.speed);
  const dim = useBackground((s) => s.dim);
  const [bakedUrl, setBakedUrl] = useState('');
  const [hidden, setHidden] = useState(() => document.hidden);
  const [focused, setFocused] = useState(() => document.hasFocus());
  const [reducedMotion, setReducedMotion] = useState(
    () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
  );
  const layerRef = useRef<HTMLDivElement>(null);
  const motionRef = useRef<HTMLDivElement>(null);
  const glowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onVisibility = () => setHidden(document.hidden);
    const onBlur = () => setFocused(false);
    const onFocus = () => setFocused(true);
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const onMedia = () => setReducedMotion(!!media?.matches);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    media?.addEventListener?.('change', onMedia);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      media?.removeEventListener?.('change', onMedia);
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (imageUrl) root.dataset.appBackground = 'true';
    else delete root.dataset.appBackground;
    return () => { delete root.dataset.appBackground; };
  }, [imageUrl]);

  useEffect(() => {
    let cancelled = false;
    let created = '';
    setBakedUrl('');
    if (!imageUrl) return undefined;
    bakeBackgroundImage(imageUrl, blur, fit)
      .then((url) => {
        if (cancelled) {
          URL.revokeObjectURL(url);
          return;
        }
        created = url;
        setBakedUrl(url);
      })
      .catch(() => {
        if (!cancelled) setBakedUrl('');
      });
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [imageUrl, blur, fit]);

  const paused = hidden || !focused;
  const motionActive = backgroundShouldAnimate({
    hasImage: !!imageUrl,
    motion,
    paused,
    reducedMotion,
  });

  useEffect(() => {
    const layer = layerRef.current;
    const node = motionRef.current;
    const glow = glowRef.current;
    if (!layer || !node || !glow) return undefined;
    const reset = () => {
      node.style.transition = 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)';
      node.style.transform = 'none';
      node.style.willChange = 'auto';
      glow.style.opacity = '0';
      layer.dataset.interactionRunning = 'false';
    };
    if (!motionActive) {
      reset();
      return undefined;
    }
    let raf = 0;
    let pointerX = window.innerWidth / 2;
    let pointerY = window.innerHeight / 2;
    const paint = () => {
      raf = 0;
      const response = backgroundPointerResponse(
        { motion, speed },
        { x: pointerX, y: pointerY },
        { width: window.innerWidth, height: window.innerHeight },
      );
      node.style.transition = `transform ${response.transitionMs}ms cubic-bezier(0.22, 1, 0.36, 1)`;
      node.style.transform = `translate3d(${response.translateX}%, ${response.translateY}%, 0) scale(${response.scale})`;
      node.style.willChange = 'transform';
      glow.style.transition = `transform ${response.transitionMs}ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease`;
      glow.style.transform = `translate3d(${Math.round(response.glowX - 280)}px, ${Math.round(response.glowY - 280)}px, 0)`;
      glow.style.opacity = String(response.glowOpacity);
      layer.dataset.interactionRunning = 'true';
    };
    const onMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      pointerX = event.clientX;
      pointerY = event.clientY;
      if (!raf) raf = window.requestAnimationFrame(paint);
    };
    const onLeave = () => {
      if (raf) {
        window.cancelAnimationFrame(raf);
        raf = 0;
      }
      reset();
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    document.documentElement.addEventListener('mouseleave', onLeave);
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', onMove);
      document.documentElement.removeEventListener('mouseleave', onLeave);
      reset();
    };
  }, [motionActive, motion, speed]);

  return (
    <div
      className={`app-background-layer${imageUrl ? ' has-image' : ''}`}
      ref={layerRef}
      data-background-layer
      data-has-image={imageUrl ? 'true' : 'false'}
      data-image-ready={imageUrl && imageReady ? 'true' : 'false'}
      data-render-mode={bakedUrl ? 'baked' : imageUrl ? 'fallback' : 'idle'}
      data-motion={motion}
      data-paused={paused ? 'true' : 'false'}
      data-interaction-ready={motionActive ? 'true' : 'false'}
      data-interaction-running="false"
      aria-hidden
    >
      {imageUrl && (
        <>
          <div
            className="app-background-motion"
            ref={motionRef}
            data-background-motion
            style={{ willChange: motionActive ? 'transform' : 'auto' }}
          >
            <img
              className="app-background-image"
              data-background-image
              src={bakedUrl || imageUrl}
              alt=""
              draggable={false}
              onLoad={() => useBackground.getState().markImageReady()}
              onError={() => {
                if (bakedUrl) setBakedUrl('');
                else useBackground.getState().reportImageError('背景图片无法显示，请重新选择图片');
              }}
              style={{
                opacity,
                objectFit: bakedUrl ? 'cover' : fit === 'cover' ? 'cover' : 'contain',
                filter: bakedUrl ? 'none' : blur > 0 ? `blur(${blur}px)` : 'none',
              }}
            />
          </div>
          <div className="app-background-scrim" data-background-scrim style={{ opacity: dim }} />
          <div className="app-background-pointer" ref={glowRef} data-background-pointer />
        </>
      )}
    </div>
  );
}
