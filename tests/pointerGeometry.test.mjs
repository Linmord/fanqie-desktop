import assert from 'node:assert/strict';
import test from 'node:test';

import {
  classifyReaderPointer,
  isReaderClickGesture,
  mergeLineRects,
  pointInTextLines,
  readerSideZoneAt,
  readerSideZoneWidth,
} from '../src/components/Reader/pointerGeometry.ts';

test('同一行内相邻文本矩形合并成整行，不同行保持分离', () => {
  const lines = mergeLineRects([
    { left: 40, top: 10, right: 120, bottom: 28 },
    { left: 118, top: 10.5, right: 210, bottom: 28 },
    { left: 10, top: 34, right: 150, bottom: 52 },
  ]);
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0], { left: 40, top: 10, right: 210, bottom: 28 });
  assert.deepEqual(lines[1], { left: 10, top: 34, right: 150, bottom: 52 });
});

test('单击判定排除拖动、选字和右键，正常左键单击才生效', () => {
  const base = { button: 0, dx: 2, dy: -3, selectionText: '', blocked: false };
  assert.equal(isReaderClickGesture(base), true);
  assert.equal(isReaderClickGesture({ ...base, dx: 7 }), false);
  assert.equal(isReaderClickGesture({ ...base, dy: -7 }), false);
  assert.equal(isReaderClickGesture({ ...base, selectionText: '选中的正文' }), false);
  assert.equal(isReaderClickGesture({ ...base, button: 2 }), false);
  assert.equal(isReaderClickGesture({ ...base, blocked: true }), false);
});

test('只有落在文本行矩形内才算命中字形范围', () => {
  const lines = [
    { left: 36, top: 10, right: 280, bottom: 28 },
    { left: 36, top: 40, right: 180, bottom: 58 },
  ];
  assert.equal(pointInTextLines({ x: 100, y: 18 }, lines), true);
  assert.equal(pointInTextLines({ x: 35, y: 18 }, lines), false);
  assert.equal(pointInTextLines({ x: 281, y: 18 }, lines), false);
  assert.equal(pointInTextLines({ x: 100, y: 34 }, lines), false);
  assert.equal(pointInTextLines({ x: 200, y: 48 }, lines), false);
});

test('段落块边缘/空白/行间归背景，正文行内归段落，按钮保持 none', () => {
  const lineRects = [
    { left: 36, top: 10, right: 280, bottom: 28 },
    { left: 36, top: 40, right: 180, bottom: 58 },
  ];
  const base = {
    blocked: false,
    inReadingSurface: true,
    hasParagraph: true,
    lineRects,
  };
  assert.equal(classifyReaderPointer({ ...base, point: { x: 8, y: 18 } }), 'background');
  assert.equal(classifyReaderPointer({ ...base, point: { x: 300, y: 18 } }), 'background');
  assert.equal(classifyReaderPointer({ ...base, point: { x: 100, y: 34 } }), 'background');
  assert.equal(classifyReaderPointer({ ...base, point: { x: 210, y: 48 } }), 'background');
  assert.equal(classifyReaderPointer({ ...base, point: { x: 100, y: 18 } }), 'paragraph');
  assert.equal(classifyReaderPointer({ ...base, blocked: true, point: { x: 100, y: 18 } }), 'none');
  assert.equal(classifyReaderPointer({
    ...base,
    inReadingSurface: false,
    point: { x: 100, y: 18 },
  }), 'none');
  assert.equal(classifyReaderPointer({
    ...base,
    hasParagraph: false,
    lineRects: [],
    point: { x: 300, y: 18 },
  }), 'background');
});

test('左右翻页热区覆盖整块可见宽度，正文中间不误触', () => {
  assert.equal(readerSideZoneWidth(1280), 380);
  assert.equal(readerSideZoneWidth(1000), 320);
  assert.equal(readerSideZoneAt(0, 1000), 'left');
  assert.equal(readerSideZoneAt(320, 1000), 'left');
  assert.equal(readerSideZoneAt(321, 1000), null);
  assert.equal(readerSideZoneAt(500, 1000), null);
  assert.equal(readerSideZoneAt(679, 1000), null);
  assert.equal(readerSideZoneAt(680, 1000), 'right');
  assert.equal(readerSideZoneAt(1000, 1000), 'right');
  assert.equal(readerSideZoneAt(1900, 1920), 'right');
  assert.equal(readerSideZoneAt(960, 1920), null);
  assert.equal(readerSideZoneAt(Number.NaN, 1000), null);
});
