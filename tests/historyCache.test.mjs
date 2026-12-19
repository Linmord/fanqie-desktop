import assert from 'node:assert/strict';
import test from 'node:test';

import { readHistoryCache, writeHistoryCache } from '../src/services/historyCache.ts';

class MemoryStorage {
  #data = new Map();

  getItem(key) {
    return this.#data.has(key) ? this.#data.get(key) : null;
  }

  setItem(key, value) {
    this.#data.set(key, String(value));
  }

  removeItem(key) {
    this.#data.delete(key);
  }

  clear() {
    this.#data.clear();
  }
}

const storage = new MemoryStorage();
globalThis.localStorage = storage;

test('历史缓存按账号隔离，并只把旧版全局缓存迁移给首个账号', () => {
  storage.clear();
  storage.setItem('fanqie.history.v1', JSON.stringify({
    at: 123,
    items: [{ book: { id: 'legacy-book' } }],
  }));

  const first = readHistoryCache('account-a');
  assert.equal(first.at, 123);
  assert.equal(first.items[0].book.id, 'legacy-book');
  assert.equal(storage.getItem('fanqie.history.v1'), null);

  const second = readHistoryCache('account-b');
  assert.deepEqual(second, { items: [], at: 0 });

  writeHistoryCache([{ book: { id: 'book-b' } }], 'account-b');
  assert.equal(readHistoryCache('account-b').items[0].book.id, 'book-b');
  assert.equal(readHistoryCache('account-a').items[0].book.id, 'legacy-book');
});
