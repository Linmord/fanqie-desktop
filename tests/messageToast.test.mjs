import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_MESSAGE_TOAST_DURATION,
  dismissMessageToast,
  showMessageToast,
  useMessageToast,
} from '../src/stores/messageToast.ts';

test('消息提示框默认 5 秒自动关闭，同 id 新消息替换旧消息', () => {
  useMessageToast.setState({ items: [] });
  const id = showMessageToast({ title: '发现新版本 v1.8.0' });
  assert.equal(DEFAULT_MESSAGE_TOAST_DURATION, 5000);
  assert.equal(useMessageToast.getState().items.length, 1);
  const first = useMessageToast.getState().items[0];
  assert.equal(first.duration, 5000);
  assert.equal(first.tone, undefined);

  showMessageToast({
    id,
    tone: 'update',
    title: '发现新版本 v1.8.1',
    duration: 5000,
  });
  const items = useMessageToast.getState().items;
  assert.equal(items.length, 1);
  assert.equal(items[0].title, '发现新版本 v1.8.1');
  assert.ok(items[0].token > first.token);

  dismissMessageToast(id);
  assert.equal(useMessageToast.getState().items.length, 0);
});
