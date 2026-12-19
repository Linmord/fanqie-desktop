import assert from 'node:assert/strict';
import test from 'node:test';

import {
  dramaAdaptationCandidates,
  isPlayableAdaptation,
} from '../src/services/dramaAdaptationFilter.ts';

test('改编候选保留章节绑定的剧，并等待探活过滤章节切片', () => {
  const raw = {
    match_video_id: 'not-a-series',
    NovelToVideoMap: {
      chapter1: [{ series_id: 'series-main', video_id: 'video1' }],
      chapter2: [{ series_id: 'series-main', video_id: 'video2' }],
    },
    video_cover_map: {
      'series-other': 'https://example.com/other.jpg',
      'chapter-clip-4': 'https://example.com/clip.jpg',
    },
  };
  assert.deepEqual(dramaAdaptationCandidates(raw), [
    'series-main',
    'not-a-series',
    'series-other',
    'chapter-clip-4',
  ]);
});

test('同一封面的重复章节切片只保留一个代表候选', () => {
  const raw = {
    video_cover_map: {
      clip1: 'https://example.com/same.jpg',
      clip2: 'https://example.com/same.jpg',
      fullshow: 'https://example.com/other.jpg',
    },
  };
  assert.deepEqual(dramaAdaptationCandidates(raw), ['fullshow', 'clip1']);
});

test('只认绑定本书且类型可播放的完整改编剧', () => {
  const info = (patch = {}) => ({
    title: '改编剧',
    episodeCount: 70,
    contentType: 1004,
    playable: true,
    relatedNovelBookId: 'book-1',
    ...patch,
  });
  assert.equal(isPlayableAdaptation(info(), 'book-1'), true);
  assert.equal(isPlayableAdaptation(info({ contentType: 1001, episodeCount: 1 }), 'book-1'), false);
  assert.equal(isPlayableAdaptation(info({ relatedNovelBookId: 'book-2' }), 'book-1'), false);
  assert.equal(isPlayableAdaptation(info({ playable: false }), 'book-1'), false);
});
