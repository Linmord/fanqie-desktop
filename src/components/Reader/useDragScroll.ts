import { useEffect, type RefObject } from 'react';

/**
 * 按住拖动来滚动（上下模式漫画、小说滚动模式）。
 *
 * 只接管鼠标/触控笔：触摸交给系统原生惯性滚动，硬抢反而更顿。
 * epoch 用来在滚动容器刚挂载 / 换排版时重新绑一次——ref 本身不会触发 effect。
 */
export function useDragScroll(
  ref: RefObject<HTMLElement | null>,
  enabled: boolean,
  epoch: number,
) {
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    let down = false;
    let moved = false;
    let sx = 0;
    let sy = 0;
    let top = 0;
    let pid = -1;

    // 按钮、链接、输入框和 antd 控件不抢拖动
    const isControl = (target: EventTarget | null) => !!(target as HTMLElement | null)
      ?.closest?.('button, a, input, textarea, select, .ant-slider, .ant-select, .no-drag');

    const onDown = (e: PointerEvent) => {
      if (e.pointerType === 'touch' || e.button !== 0 || isControl(e.target)) return;
      down = true;
      moved = false;
      sx = e.clientX;
      sy = e.clientY;
      top = el.scrollTop;
      pid = e.pointerId;
    };

    const onMove = (e: PointerEvent) => {
      if (!down || e.pointerId !== pid) return;
      const dx = e.clientX - sx;
      const dy = e.clientY - sy;
      if (!moved) {
        // 先动过 6px 才算拖动，避免手抖把双击 / 点击吃掉
        if (Math.abs(dx) + Math.abs(dy) < 6) return;
        moved = true;
        el.classList.add('drag-scroll');
        try { el.setPointerCapture(pid); } catch { /* 指针可能已经抬起 */ }
      }
      e.preventDefault();
      el.scrollTop = top - dy;
    };

    const finish = () => {
      if (!down) return;
      down = false;
      el.classList.remove('drag-scroll');
      if (!moved) return;
      moved = false;
      // 拖完松手会补一个 click，双击也会被拆掉：吞掉这一次
      const swallow = (ev: MouseEvent) => {
        ev.stopPropagation();
        ev.preventDefault();
      };
      window.addEventListener('click', swallow, { capture: true, once: true });
    };

    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', finish);
    el.addEventListener('pointercancel', finish);
    return () => {
      el.classList.remove('drag-scroll');
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', finish);
      el.removeEventListener('pointercancel', finish);
    };
  }, [ref, enabled, epoch]);
}
