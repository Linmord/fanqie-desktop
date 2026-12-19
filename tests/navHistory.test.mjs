import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createRecommendationRoot,
  initialNavStack,
  isRecommendationHref,
  previousNavEntry,
  reduceNavStack,
} from '../src/services/navStack.ts';

const entry = (key, href, historyIdx) => ({ key, href, historyIdx });

test('推荐页是起点：首页本身没有可返回的上一页', () => {
  const home = entry('home', '/', 0);
  const stack = initialNavStack(home);
  assert.equal(isRecommendationHref('/'), true);
  assert.equal(isRecommendationHref('/?fromRank=1'), true);
  assert.equal(isRecommendationHref('/settings'), false);
  assert.equal(stack.length, 1);
  assert.equal(previousNavEntry(stack), null);
});

test('推荐-短剧-设置：逐级返回先到短剧，再回推荐', () => {
  const home = entry('home', '/', 0);
  const drama = entry('drama', '/drama/7595143882485025816', 1);
  const settings = entry('settings', '/settings', 2);

  let stack = initialNavStack(home);
  stack = reduceNavStack(stack, drama, 'PUSH');
  stack = reduceNavStack(stack, settings, 'PUSH');

  assert.equal(previousNavEntry(stack)?.key, 'drama');
  stack = reduceNavStack(stack, drama, 'POP');
  assert.equal(previousNavEntry(stack)?.key, 'home');
  stack = reduceNavStack(stack, home, 'POP');
  assert.equal(previousNavEntry(stack), null);
  assert.equal(stack.length, 1);
});

test('回到推荐页会重置为起点，不把之前的设置页算作上一页', () => {
  const home = entry('home', '/', 0);
  const drama = entry('drama', '/drama/1', 1);
  const settings = entry('settings', '/settings', 2);
  const homeAgain = entry('home-again', '/', 3);

  let stack = initialNavStack(home);
  stack = reduceNavStack(stack, drama, 'PUSH');
  stack = reduceNavStack(stack, settings, 'PUSH');
  stack = reduceNavStack(stack, homeAgain, 'PUSH');

  assert.equal(stack.length, 1);
  assert.equal(stack[0].key, 'home-again');
  assert.equal(stack[0].synthetic, false);
  assert.equal(previousNavEntry(stack), null);
  const nextDrama = entry('drama-next', '/drama/2', 4);
  stack = reduceNavStack(stack, nextDrama, 'PUSH');
  assert.equal(previousNavEntry(stack)?.key, 'home-again');
});

test('直接打开深链时把推荐页补成合成起点', () => {
  const settings = entry('settings', '/settings', 0);
  const stack = initialNavStack(settings);
  assert.equal(stack.length, 2);
  assert.equal(stack[0].key, createRecommendationRoot().key);
  assert.equal(stack[0].href, '/');
  assert.equal(stack[0].synthetic, true);
  assert.equal(stack[1].key, 'settings');
  assert.equal(previousNavEntry(stack)?.key, createRecommendationRoot().key);
  assert.equal(previousNavEntry(stack)?.synthetic, true);
  const search = entry('search', '/search', 1);
  const next = reduceNavStack(stack, search, 'PUSH');
  assert.equal(previousNavEntry(next)?.key, 'settings');
});

test('替换导航只改当前页，不吞掉之前的页面', () => {
  const home = entry('home', '/', 0);
  const history = entry('history', '/history', 1);
  const shelf = entry('shelf', '/bookshelf?tab=history', 1);
  let stack = initialNavStack(home);
  stack = reduceNavStack(stack, history, 'PUSH');
  stack = reduceNavStack(stack, shelf, 'REPLACE');
  assert.deepEqual(stack.map((item) => item.key), ['home', 'shelf']);
  assert.equal(previousNavEntry(stack)?.key, 'home');
});

test('浏览器前进重新入栈，跨过推荐页原生回退时回收到合成起点', () => {
  const home = entry('home', '/', 0);
  const drama = entry('drama', '/drama/1', 1);
  const settings = entry('settings', '/settings', 2);
  let stack = reduceNavStack(reduceNavStack(initialNavStack(home), drama, 'PUSH'), settings, 'PUSH');

  stack = reduceNavStack(stack, drama, 'POP');
  stack = reduceNavStack(stack, settings, 'POP');
  assert.deepEqual(stack.map((item) => item.key), ['home', 'drama', 'settings']);

  const homeAgain = entry('home-again', '/', 5);
  stack = reduceNavStack(stack, homeAgain, 'PUSH');
  assert.deepEqual(stack.map((item) => item.key), ['home-again']);
  const previousDrama = entry('drama-old', '/drama/1', 4);
  stack = reduceNavStack(stack, previousDrama, 'POP');
  assert.equal(stack.length, 2);
  assert.equal(stack[0].synthetic, true);
  assert.equal(stack[1].key, 'drama-old');
});

test('重复点击同一入口不叠出原地不动的返回层', () => {
  const home = entry('home', '/', 0);
  const drama = entry('drama-1', '/drama/1', 1);
  const dramaAgain = entry('drama-2', '/drama/1', 2);
  let stack = initialNavStack(home);
  stack = reduceNavStack(stack, drama, 'PUSH');
  stack = reduceNavStack(stack, dramaAgain, 'PUSH');
  assert.deepEqual(stack.map((item) => item.key), ['home', 'drama-2']);
  assert.equal(previousNavEntry(stack)?.key, 'home');
});
