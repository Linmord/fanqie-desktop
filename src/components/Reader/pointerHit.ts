import {
  classifyReaderPointer,
  mergeLineRects,
  type PointerKind,
  type PointerRect,
} from './pointerGeometry';

export const READER_POINTER_BLOCK_SELECTOR = [
  'button', 'a', 'input', 'textarea', 'select', 'label', 'img', 'figure',
  '[role="button"]', '.ant-slider', '.ant-select', '.ant-popover', '.ant-dropdown',
  '.ant-drawer', '.ant-modal', '.reader-header', '.reader-nav', '.audio-bar',
  '.reader-fab-group', '.reader-search', '.reader-figure', '.reader-pointer-overlay',
].join(',');

const TEXT_SKIP_SELECTOR = [
  'button', 'a', 'input', 'textarea', 'select', '.para-comment',
  '[data-reader-pointer-ignore]', '.anticon', 'svg',
].join(',');

const COMIC_POINTER_BLOCK_SELECTOR = [
  'button', 'a', 'input', 'textarea', 'select', 'label',
  '[role="button"]', '.ant-slider', '.ant-select', '.ant-popover', '.ant-dropdown',
  '.ant-drawer', '.ant-modal', '.reader-header', '.reader-nav', '.audio-bar',
  '.reader-fab-group', '.reader-search', '.comic-fail', '.comic-chapter-sep',
].join(',');

export interface ReaderPointerHit {
  kind: PointerKind;
  paragraph: HTMLElement | null;
  lineRects: PointerRect[];
}

function textLineRects(paragraph: HTMLElement): PointerRect[] {
  const rects: PointerRect[] = [];
  const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (!parent || parent.closest(TEXT_SKIP_SELECTOR)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let node = walker.nextNode();
  while (node) {
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const rect of Array.from(range.getClientRects())) {
      if (rect.width > 0.5 && rect.height > 0.5) {
        rects.push({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
      }
    }
    node = walker.nextNode();
  }
  return mergeLineRects(rects);
}

export function resolveReaderPointerHit(root: HTMLElement, x: number, y: number): ReaderPointerHit {
  const target = document.elementFromPoint(x, y) as Element | null;
  if (!target || !root.contains(target)) return { kind: 'none', paragraph: null, lineRects: [] };
  if (target.closest(READER_POINTER_BLOCK_SELECTOR)) {
    return { kind: 'none', paragraph: null, lineRects: [] };
  }
  const surface = target.closest('.reader-body, .reader-paged');
  const inReadingSurface = !!surface && root.contains(surface);
  const candidate = target.closest<HTMLElement>('.reader-para, .reader-chapter-title');
  const paragraph = inReadingSurface && candidate && root.contains(candidate) ? candidate : null;
  const lineRects = paragraph ? textLineRects(paragraph) : [];
  const kind = classifyReaderPointer({
    blocked: false,
    inReadingSurface,
    hasParagraph: !!paragraph,
    point: { x, y },
    lineRects,
  });
  return { kind, paragraph: kind === 'paragraph' ? paragraph : null, lineRects };
}

export function resolveComicPointerHit(root: HTMLElement, x: number, y: number): ReaderPointerHit {
  const target = document.elementFromPoint(x, y) as Element | null;
  if (!target || !root.contains(target)) return { kind: 'none', paragraph: null, lineRects: [] };
  if (target.closest(COMIC_POINTER_BLOCK_SELECTOR)) {
    return { kind: 'none', paragraph: null, lineRects: [] };
  }
  const surface = target.closest('.comic-strip, .comic-paged');
  if (!surface || !root.contains(surface)) return { kind: 'none', paragraph: null, lineRects: [] };
  return { kind: 'background', paragraph: null, lineRects: [] };
}
