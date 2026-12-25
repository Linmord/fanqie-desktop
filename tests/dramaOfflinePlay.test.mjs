import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isOfflineDramaQuery,
  offlineDramaPath,
  shouldHintOnlineSeriesOffline,
} from '../src/services/dramaOfflinePlay.ts';

test('离线全剧查询参数只认 offline=1', () => {
  assert.equal(isOfflineDramaQuery('?offline=1'), true);
  assert.equal(isOfflineDramaQuery('?pip=1&offline=1'), true);
  assert.equal(isOfflineDramaQuery('?offline=0'), false);
  assert.equal(isOfflineDramaQuery(''), false);
});

test('离线全剧入口路径保留季 id 并带回退', () => {
  assert.equal(offlineDramaPath('7662740074785672216'), '/drama/7662740074785672216?offline=1');
  assert.equal(offlineDramaPath('', '7662740074785672216'), '/drama/7662740074785672216?offline=1');
  assert.equal(offlineDramaPath('', ''), '/drama');
});

test('在线全剧未整季下载时提示离线入口，离线模式或已齐时不提示', () => {
  assert.equal(shouldHintOnlineSeriesOffline(false, false, 3, 120), true);
  assert.equal(shouldHintOnlineSeriesOffline(false, false, 120, 120), false);
  assert.equal(shouldHintOnlineSeriesOffline(true, false, 3, 120), false);
  assert.equal(shouldHintOnlineSeriesOffline(false, true, 3, 120), false);
  assert.equal(shouldHintOnlineSeriesOffline(false, false, 0, 0), false);
});
