import assert from 'node:assert/strict';
import test from 'node:test';

import {
  shelfChapterProgress,
  shelfHasUpdate,
  shelfProgressUnit,
  shelfUpdatedBookIds,
} from '../src/services/bookshelfProgress.ts';

test('书架章节数按内容类型选单位并钳制展示范围', () => {
  assert.equal(shelfProgressUnit('novel'), '章');
  assert.equal(shelfProgressUnit('comic'), '话');
  assert.equal(shelfProgressUnit('audio'), '集');
  assert.equal(shelfProgressUnit('drama'), '集');

  const base = {
    lastReadChapterId: 'c1',
    lastReadIndex: 41,
    chapterCount: 120,
  };
  assert.equal(shelfChapterProgress(base, 'novel'), '42/120 章');
  assert.equal(shelfChapterProgress({ ...base, lastReadIndex: 999 }, 'novel'), '120/120 章');
  assert.equal(shelfChapterProgress({ ...base, lastReadIndex: 6, chapterCount: 80 }, 'drama'), '7/80 集');
  assert.equal(shelfChapterProgress({ ...base, lastReadIndex: 11, chapterCount: 50 }, 'comic'), '12/50 话');
  assert.equal(shelfChapterProgress({ ...base, lastReadChapterId: '' }, 'novel'), null);
  assert.equal(shelfChapterProgress({ ...base, lastReadIndex: undefined }, 'novel'), null);
  assert.equal(shelfChapterProgress({ ...base, chapterCount: 0 }, 'novel'), null);
});

test('书架更新角标只在上次阅读后出新章且尚未读完时出现', () => {
  const base = {
    lastReadChapterId: 'c1',
    lastReadIndex: 41,
    chapterCount: 120,
    lastChapterAt: '2026-12-19T12:00:00.000Z',
    updatedAt: '2026-12-18T12:00:00.000Z',
  };
  assert.equal(shelfHasUpdate(base), true);
  assert.equal(shelfHasUpdate({ ...base, lastChapterAt: base.updatedAt }), false);
  assert.equal(shelfHasUpdate({ ...base, lastChapterAt: '2026-12-17T12:00:00.000Z' }), false);
  assert.equal(shelfHasUpdate({ ...base, lastReadIndex: 119 }), false);
  assert.equal(shelfHasUpdate({ ...base, lastChapterAt: undefined }), false);
  assert.equal(shelfHasUpdate({ ...base, lastChapterAt: 'bad-date' }), false);
  assert.equal(shelfHasUpdate({ ...base, lastReadChapterId: '' }), false);
});

test('有更新分组收录所有同步后发现更新的书', () => {
  const updated = {
    book: { id: 'updated' },
    lastReadChapterId: 'c1',
    lastReadIndex: 2,
    chapterCount: 20,
    lastChapterAt: '2026-12-19T12:00:00.000Z',
    updatedAt: '2026-12-18T12:00:00.000Z',
  };
  const readLatest = {
    ...updated,
    book: { id: 'read-latest' },
    lastReadIndex: 19,
  };
  const noUpdate = {
    ...updated,
    book: { id: 'no-update' },
    lastChapterAt: '2026-12-17T12:00:00.000Z',
  };
  const ids = shelfUpdatedBookIds([updated, readLatest, noUpdate]);
  assert.deepEqual([...ids], ['updated']);
});
