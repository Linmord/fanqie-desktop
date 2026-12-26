import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const readSrc = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const theaterCss = readSrc('../src/styles/drama-theater.css');
const mobileCss = readSrc('../src/styles/drama-theater-mobile.css');
const dramaCss = readSrc('../src/styles/drama.css');

/** 从 header 起点（包含该行）按花括号配对截取完整块 */
function extractBlock(css, startIndex) {
  const open = css.indexOf('{', startIndex);
  assert.ok(open >= 0, `no "{" after index ${startIndex}`);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(startIndex, i + 1);
    }
  }
  throw new Error('unbalanced braces');
}

function findBlock(css, needle) {
  const index = css.indexOf(needle);
  assert.ok(index >= 0, `missing CSS block: ${needle}`);
  return extractBlock(css, index);
}

test('窄窗基础布局覆盖全部高度，手机竖屏 App 浮层只在「宽 ≤760 且高 ≥600」时启用', () => {
  const mediaLines = mobileCss
    .split(/\r?\n/)
    .filter((line) => line.trim().startsWith('@media') && line.includes('max-width: 760px'));
  assert.ok(mediaLines.length > 0, 'mobile css should contain @media rules');
  const baseBlocks = mediaLines.filter((line) => line.trim() === '@media (max-width: 760px) {');
  assert.equal(baseBlocks.length, 2, '两个基础窄窗块（竖屏 + 横屏）应覆盖全部高度');
  for (const line of mediaLines) {
    if (baseBlocks.includes(line)) {
      assert.ok(!/min-height:\s*600px/.test(line), `base narrow block must not be height-gated: ${line}`);
    } else {
      assert.match(line, /min-height:\s*600px/, `mobile overlay rule must be height-gated: ${line}`);
    }
  }
});

test('桌面窄矮窗有独立紧凑布局：隐藏手机浮层并恢复桌面功能栏', () => {
  const block = findBlock(theaterCss, '@media (max-width: 760px) and (max-height: 599px)');
  for (const selector of [
    '.drama-mobile-top',
    '.drama-mobile-rail',
    '.drama-mobile-info',
    '.drama-mobile-dock',
    '.drama-mobile-bigplay',
    '.drama-mobile-sheet',
  ]) {
    assert.ok(block.includes(selector), `short-narrow block should hide ${selector}`);
  }
  // 基础窄窗块隐藏了 controls-top，紧凑块必须在全屏与非全屏下都恢复
  assert.match(block, /\.drama-page\.theater-mode \.drama-player \.drama-controls-top\s*\{\s*display:\s*flex\s*!important/);
  assert.match(block, /\.drama-page\.theater-mode \.drama-player \.drama-controls-actions\s*\{\s*display:\s*inline-flex\s*!important/);
  assert.match(block, /\.drama-controls-bar/);
  assert.match(block, /\.drama-page\.theater-mode \.drama-player \.drama-pick-act\s*\{[\s\S]*?display:\s*inline-flex/);
  assert.match(block, /\.drama-page\.theater-mode \.drama-player:not\(\.fullscreen\):not\(:fullscreen\) \.drama-ep-rail\s*,\s*[\s\S]*?\{[\s\S]*?display:\s*flex\s*;/);
  assert.match(block, /\.drama-page\.theater-mode \.drama-player\.portrait:not\(\.fullscreen\):not\(:fullscreen\) \.drama-ep-rail\s*\{[\s\S]*?display:\s*flex\s*;/);
  // 窄矮窗选集面板为居中宽面板，而不是贴底全宽抽屉
  assert.match(block, /\.drama-inplayer-eps\s*>\s*\.drama-fs-drawer\.theater-sheet/);
  assert.match(block, /width:\s*min\(760px,\s*100%\)\s*!important/);
});

test('桌面横屏非全屏选集面板：视口级居中宽弹层 + 可滚动多列网格', () => {
  const marker = theaterCss.indexOf('桌面横屏（非全屏）选集/下载面板');
  assert.ok(marker >= 0, 'landscape wide drawer block comment missing');
  const mediaStart = theaterCss.indexOf('@media (min-width: 761px)', marker);
  assert.ok(mediaStart >= 0);
  const block = extractBlock(theaterCss, mediaStart);
  assert.match(block, /\.drama-inplayer-eps\s*\{[^}]*position:\s*fixed/);
  assert.match(block, /justify-content:\s*center/);
  assert.match(block, /width:\s*min\(900px,\s*100%\)/);
  assert.match(block, /max-height:\s*min\(84vh,\s*640px\)/);
  assert.match(block, /grid-template-columns:\s*repeat\(auto-fill,\s*minmax\(80px,\s*1fr\)\)/);
  assert.match(block, /\.drama-fs-grid\s*\{[^}]*overflow-y:\s*auto/);
  assert.match(block, /\.drama-download-actions\s*\{[^}]*flex-wrap:\s*wrap/);
});

test('季条箭头改为行内占位，不再绝对定位压住季标签', () => {
  const arrow = findBlock(dramaCss, '.drama-fs-season-arrow {');
  assert.ok(!/position:\s*absolute/.test(arrow), 'arrow must not be absolutely positioned');
  assert.match(arrow, /position:\s*static/);
  assert.match(arrow, /flex:\s*none/);
  const available = findBlock(dramaCss, '.drama-fs-season-arrow.is-available {');
  assert.match(available, /width:\s*28px/);
  assert.match(available, /opacity:\s*0\.92/);
  const bar = findBlock(dramaCss, '.drama-fs-season-bar {');
  assert.match(bar, /min-width:\s*0/);
  assert.match(bar, /scroll-padding-inline:\s*8px/);
  const chip = findBlock(dramaCss, '.drama-fs-season-chip {');
  assert.match(chip, /flex:\s*none/);
  assert.match(chip, /white-space:\s*nowrap/);
  assert.match(chip, /height:\s*34px/);
});
