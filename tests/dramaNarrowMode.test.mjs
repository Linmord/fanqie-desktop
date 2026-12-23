import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  DRAMA_DRAG_ACTIVATION_PX,
  DRAMA_DRAG_DAMP_MIN_RATIO,
  DRAMA_DRAG_MAX_FOLLOW_RATIO,
  DRAMA_DRAG_SWITCH_THRESHOLD_PX,
  DRAMA_NARROW_MAX_WIDTH,
  dramaDragDampRatio,
  dramaDragDirection,
  dramaDragFollowOffset,
  dramaDragIsVerticalIntent,
  isDramaNarrowWidth,
  resolveDramaFullscreen,
} from '../src/services/dramaNarrowMode.ts';

test('narrow threshold follows the existing 760px theater breakpoint', () => {
  assert.equal(DRAMA_NARROW_MAX_WIDTH, 760);
  assert.equal(isDramaNarrowWidth(759), true);
  assert.equal(isDramaNarrowWidth(760), true);
  assert.equal(isDramaNarrowWidth(761), false);
  assert.equal(isDramaNarrowWidth(0), false);
  assert.equal(isDramaNarrowWidth(Number.NaN), false);
});

test('drag direction: pull up is next, pull down is prev', () => {
  assert.equal(dramaDragDirection(-120, 0), 'next');
  assert.equal(dramaDragDirection(120, 0), 'prev');
  assert.equal(dramaDragDirection(Number.NaN, 0), null);
  assert.equal(dramaDragDirection(-120, Number.POSITIVE_INFINITY), null);
});

test('drag below threshold does not switch', () => {
  assert.equal(dramaDragDirection(-(DRAMA_DRAG_SWITCH_THRESHOLD_PX - 1), 0), null);
  assert.equal(dramaDragDirection(DRAMA_DRAG_SWITCH_THRESHOLD_PX - 1, 0), null);
  assert.equal(dramaDragDirection(0, 0), null);
});

test('drag exactly at threshold switches', () => {
  assert.equal(dramaDragDirection(-DRAMA_DRAG_SWITCH_THRESHOLD_PX, 0), 'next');
  assert.equal(dramaDragDirection(DRAMA_DRAG_SWITCH_THRESHOLD_PX, 0), 'prev');
});

test('diagonal drags are not treated as episode switches', () => {
  // mostly horizontal: |dy| must exceed |dx| * ratio
  assert.equal(dramaDragDirection(-80, 80), null);
  // |dy| == |dx| * ratio is not strictly greater, so null
  assert.equal(dramaDragDirection(90, 60), null);
  // clearly vertical
  assert.equal(dramaDragDirection(120, 60), 'prev');
});

test('vertical intent activates follow only past activation px and vertical dominance', () => {
  assert.equal(dramaDragIsVerticalIntent(DRAMA_DRAG_ACTIVATION_PX, 0), true);
  assert.equal(dramaDragIsVerticalIntent(DRAMA_DRAG_ACTIVATION_PX - 1, 0), false);
  assert.equal(dramaDragIsVerticalIntent(40, 40), false);
  assert.equal(dramaDragIsVerticalIntent(-40, 10), true);
});

test('damping ramps smoothly from min ratio to full follow at the threshold', () => {
  assert.equal(dramaDragDampRatio(0), DRAMA_DRAG_DAMP_MIN_RATIO);
  assert.equal(dramaDragDampRatio(DRAMA_DRAG_SWITCH_THRESHOLD_PX), 1);
  assert.equal(dramaDragDampRatio(DRAMA_DRAG_SWITCH_THRESHOLD_PX * 4), 1);
  const mid = dramaDragDampRatio(DRAMA_DRAG_SWITCH_THRESHOLD_PX / 2);
  assert.ok(mid > DRAMA_DRAG_DAMP_MIN_RATIO && mid < 1, `mid ratio ${mid}`);
  assert.equal(dramaDragDampRatio(40), dramaDragDampRatio(-40));
});

test('follow offset is damped below threshold and clamped to host ratio', () => {
  const host = 800;
  const ratioAt40 = dramaDragDampRatio(-40);
  assert.ok(Math.abs(dramaDragFollowOffset(-40, host) - -40 * ratioAt40) < 1e-9);
  // 过阈值后 1:1 跟手；阻尼在阈值处已接近 1，跨阈值不会跳一大段
  const atThreshold = dramaDragFollowOffset(-DRAMA_DRAG_SWITCH_THRESHOLD_PX, host);
  assert.equal(atThreshold, -DRAMA_DRAG_SWITCH_THRESHOLD_PX);
  const justBefore = dramaDragFollowOffset(-(DRAMA_DRAG_SWITCH_THRESHOLD_PX - 1), host);
  assert.ok(Math.abs(atThreshold - justBefore) < 2, `${atThreshold} vs ${justBefore}`);
  assert.equal(dramaDragFollowOffset(-200, host), -200);
  assert.equal(dramaDragFollowOffset(-10000, host), -(host * DRAMA_DRAG_MAX_FOLLOW_RATIO));
  assert.equal(dramaDragFollowOffset(10000, host), host * DRAMA_DRAG_MAX_FOLLOW_RATIO);
  assert.equal(dramaDragFollowOffset(100, 0), 0);
});

test('effective fullscreen: manual player fullscreen wins over narrow mode', () => {
  assert.deepEqual(
    resolveDramaFullscreen({ manualFullscreen: true, manualInPageFullscreen: false, narrowMode: true }),
    { fullscreen: true, inPageFullscreen: false, playerFullscreen: true },
  );
});

test('effective fullscreen: manual in-page fullscreen wins', () => {
  assert.deepEqual(
    resolveDramaFullscreen({ manualFullscreen: true, manualInPageFullscreen: true, narrowMode: false }),
    { fullscreen: true, inPageFullscreen: true, playerFullscreen: false },
  );
});

test('effective fullscreen: narrow width auto-enters in-page fullscreen', () => {
  assert.deepEqual(
    resolveDramaFullscreen({ manualFullscreen: false, manualInPageFullscreen: false, narrowMode: true }),
    { fullscreen: true, inPageFullscreen: true, playerFullscreen: false },
  );
});

test('effective fullscreen: wide and not manual means normal theater', () => {
  assert.deepEqual(
    resolveDramaFullscreen({ manualFullscreen: false, manualInPageFullscreen: false, narrowMode: false }),
    { fullscreen: false, inPageFullscreen: false, playerFullscreen: false },
  );
});

test('effective fullscreen: suppressed narrow mode stays theater (manual exit respected)', () => {
  assert.deepEqual(
    resolveDramaFullscreen({ manualFullscreen: false, manualInPageFullscreen: false, narrowMode: false }),
    { fullscreen: false, inPageFullscreen: false, playerFullscreen: false },
  );
});

const THEATER_CSS = new URL('../src/styles/drama-theater.css', import.meta.url);
const MOBILE_CSS = new URL('../src/styles/drama-theater-mobile.css', import.meta.url);

const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** 返回 index 处所处的块护栏（最内层是当前选择器，外层是 @media/@container 等） */
function enclosingBlocks(css, index) {
  const stack = [];
  let buffer = '';
  for (let i = 0; i < index; i += 1) {
    const ch = css[i];
    if (ch === '{') {
      stack.push(buffer.trim());
      buffer = '';
    } else if (ch === '}') {
      stack.pop();
      buffer = '';
    } else if (ch === ';') {
      buffer = '';
    } else {
      buffer += ch;
    }
  }
  return stack;
}

/** 取 needle 所在选择器的声明体（连同它的完整选择器列表与所在 @media 栈） */
function ruleAt(css, needle) {
  const at = css.indexOf(needle);
  assert.notEqual(at, -1, `CSS 里找不到 ${needle}`);
  const open = css.indexOf('{', at);
  const close = css.indexOf('}', open);
  // open + 1 已经“进入”这条规则，此时栈顶就是它完整的选择器列表
  const blocks = enclosingBlocks(css, open + 1);
  return {
    selectors: blocks[blocks.length - 1] ?? '',
    atRules: blocks.filter((block) => block.startsWith('@')),
    body: css.slice(open + 1, close),
  };
}

test('episode rail hides with the chrome instead of staying visible', async () => {
  const theater = stripComments(await readFile(THEATER_CSS, 'utf8'));
  const mobile = stripComments(await readFile(MOBILE_CSS, 'utf8'));

  // 曾经为「常驻」加的 .is-always-visible 与压隐藏的 !important 必须彻底退休
  assert.equal((theater + mobile).includes('is-always-visible'), false);
  assert.equal(/drama-ep-rail[^{]*\{[^}]*!important/.test(theater + mobile), false);

  // 隐藏链路一：chrome-hidden（指针停手后）与全屏控制条未 show，两种情况都收切集条
  const hide = ruleAt(theater, '.drama-main.chrome-hidden .drama-player .drama-ep-rail');
  assert.match(hide.selectors, /:has\(\.drama-controls:not\(\.show\)\) \.drama-ep-rail/);
  assert.match(hide.body, /opacity: 0;/);
  assert.match(hide.body, /visibility: hidden;/);
  // 隐藏时不能拦点击
  assert.match(hide.body, /pointer-events: none;/);

  // 窄屏（≤760px 短剧模式）没有 :fullscreen 伪类也不可能带 @media 例外，故此规则不能包在 @media 里
  assert.deepEqual(hide.atRules, []);
});

test('episode rail keeps the narrow-screen offset from the interaction rail', async () => {
  const theater = stripComments(await readFile(THEATER_CSS, 'utf8'));
  const narrow = ruleAt(theater, '.drama-player.narrow-mode .drama-ep-rail');
  assert.match(narrow.body, /right: 62px;/);
  // 让位只针对窄屏本身，不再挂在常驻类上
  assert.equal(narrow.selectors.includes('is-always-visible'), false);
  assert.deepEqual(narrow.atRules, []);
});

test('episode rail fades with a transition so wake/hide is not a jump', async () => {
  const theater = stripComments(await readFile(THEATER_CSS, 'utf8'));
  const rail = ruleAt(theater, '.drama-player .drama-ep-rail');
  assert.match(rail.body, /transition:[^;]*opacity/);
  assert.match(rail.body, /visibility/);
});
