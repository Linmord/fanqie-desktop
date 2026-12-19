export interface PointerRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface PointerPoint {
  x: number;
  y: number;
}

export type PointerKind = 'none' | 'background' | 'paragraph';

export function readerSideZoneWidth(viewportWidth: number): number {
  return Math.min(Math.max(0, viewportWidth) * 0.32, 380);
}

export function readerSideZoneAt(x: number, viewportWidth: number): 'left' | 'right' | null {
  if (!Number.isFinite(x) || !Number.isFinite(viewportWidth) || viewportWidth <= 0) return null;
  const width = readerSideZoneWidth(viewportWidth);
  if (x <= width) return 'left';
  if (x >= viewportWidth - width) return 'right';
  return null;
}

export function mergeLineRects(rects: PointerRect[]): PointerRect[] {
  const sorted = rects
    .filter((rect) => rect.right - rect.left > 0.5 && rect.bottom - rect.top > 0.5)
    .map((rect) => ({ ...rect }))
    .sort((a, b) => a.top - b.top || a.left - b.left);
  const lines: PointerRect[] = [];
  for (const rect of sorted) {
    const last = lines[lines.length - 1];
    if (!last) {
      lines.push(rect);
      continue;
    }
    const overlap = Math.min(last.bottom, rect.bottom) - Math.max(last.top, rect.top);
    const minHeight = Math.min(last.bottom - last.top, rect.bottom - rect.top);
    if (overlap > minHeight * 0.5) {
      last.left = Math.min(last.left, rect.left);
      last.right = Math.max(last.right, rect.right);
      last.top = Math.min(last.top, rect.top);
      last.bottom = Math.max(last.bottom, rect.bottom);
    } else {
      lines.push(rect);
    }
  }
  return lines;
}

export function pointInTextLines(point: PointerPoint, rects: PointerRect[]): boolean {
  return rects.some((rect) => (
    point.x >= rect.left
    && point.x <= rect.right
    && point.y >= rect.top
    && point.y <= rect.bottom
  ));
}

export function classifyReaderPointer(input: {
  blocked: boolean;
  inReadingSurface: boolean;
  hasParagraph: boolean;
  point: PointerPoint;
  lineRects: PointerRect[];
}): PointerKind {
  if (input.blocked || !input.inReadingSurface) return 'none';
  if (!input.hasParagraph) return 'background';
  return pointInTextLines(input.point, input.lineRects) ? 'paragraph' : 'background';
}

export function isReaderClickGesture(input: {
  button: number;
  dx: number;
  dy: number;
  selectionText: string;
  blocked: boolean;
}): boolean {
  if (input.button !== 0 || input.blocked) return false;
  if (input.selectionText.trim()) return false;
  return Math.abs(input.dx) <= 6 && Math.abs(input.dy) <= 6;
}
