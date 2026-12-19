import assert from 'node:assert/strict';
import test from 'node:test';

import {
  activeNarrationCue,
  cueParagraph,
  cueParagraphIndex,
  firstCueForParagraph,
} from '../src/stores/narrationCueSync.ts';

// 第 1 集 7074990077704768542 的真实 cue 窗口（abook 7072203248551087111）。
const cues = [
  { para: 0, start: 1220, end: 8690, startOffset: 0, endPara: 0, endOffset: 18 },
  { para: 1, start: 8690, end: 12450, startOffset: 0, endPara: 1, endOffset: 3 },
  { para: 2, start: 12450, end: 16450, startOffset: 0, endPara: 2, endOffset: 13 },
  { para: 2, start: 16450, end: 19710, startOffset: 14, endPara: 2, endOffset: 29 },
  { para: 2, start: 19710, end: 21890, startOffset: 30, endPara: 2, endOffset: 35 },
  { para: 3, start: 21890, end: 26850, startOffset: 0, endPara: 3, endOffset: 3 },
  { para: 4, start: 26850, end: 31330, startOffset: 0, endPara: 4, endOffset: 12 },
  { para: 4, start: 31330, end: 35250, startOffset: 13, endPara: 4, endOffset: 27 },
  { para: 4, start: 35250, end: 37350, startOffset: 28, endPara: 4, endOffset: 32 },
  { para: 5, start: 37350, end: 39310, startOffset: 0, endPara: 5, endOffset: 11 },
  { para: 5, start: 39310, end: 41310, startOffset: 12, endPara: 5, endOffset: 20 },
  { para: 5, start: 41310, end: 46450, startOffset: 21, endPara: 5, endOffset: 33 },
  { para: 5, start: 46450, end: 49290, startOffset: 34, endPara: 5, endOffset: 42 },
  { para: 6, start: 49290, end: 51090, startOffset: 0, endPara: 6, endOffset: 2 },
  { para: 116, start: 742160, end: 747642, startOffset: 15, endPara: 116, endOffset: 24 },
];

const script = [
  '欢迎收听由番茄畅听出品的都市超级玩酷！',
  '第一集。',
  '九游地狱竟敢囚禁我先天先帝，老子自爆丹田也要铲平这恐恶之地，给我毁灭吧！',
  '江北第一人民医院特级病房，一名身穿病号服的青年骤然坐起，神色癫狂。',
  '可当看清四周的环境之后，青年顿时满脸错愕，但更多的是欣喜这里是地球，我先天先地回来了！',
  '没想到铲平九宫地狱就能重返地球，太爽了！',
  '这是本闲地修仙十万年做过最正确的决定，凭得好！',
].map((text, index) => ({ index, idx: index, text }));
script.push({ index: 116, idx: 116, text: '苏神兵拒绝道，认定苏阳只是装装样子。' });

test('第1集只在 cue.start/end 窗口内高亮，首尾严格半开区间', () => {
  assert.equal(activeNarrationCue(cues, 0), undefined);
  assert.equal(activeNarrationCue(cues, 1219), undefined);
  assert.equal(activeNarrationCue(cues, 1220)?.para, 0);
  assert.equal(activeNarrationCue(cues, 8689)?.para, 0);
  assert.equal(activeNarrationCue(cues, 8690)?.para, 1);
  assert.equal(activeNarrationCue(cues, 747641)?.para, 116);
  assert.equal(activeNarrationCue(cues, 747642), undefined);
});

test('第1集旧偏移 +500/-3500 不再产生跳回或空档', () => {
  const at = (ms) => activeNarrationCue(cues, ms)?.para;
  // 旧段落2 +500 / 段落3 -3500 时，这段会 3→2→3→空档。
  assert.equal(at(12950), 2);
  assert.equal(at(18390), 2);
  assert.equal(at(20210), 2);
  assert.equal(at(22390), 3);
  assert.equal(at(23350), 3);
  assert.equal(at(26000), 3);
  assert.equal(at(26850), 4);
});

test('同一段多 cue 只更新窗口，映射回同一个脚本段落', () => {
  assert.equal(activeNarrationCue(cues, 12450)?.start, 12450);
  assert.equal(activeNarrationCue(cues, 16450)?.start, 16450);
  assert.equal(activeNarrationCue(cues, 19710)?.start, 19710);
  for (const cue of cues.filter((item) => item.para === 2)) {
    assert.equal(cueParagraph(cue, script)?.index, 2);
    assert.equal(cueParagraphIndex(cue, script), 2);
  }
  assert.equal(firstCueForParagraph(cues, script, 3)?.start, 21890);
});

test('cue.para 越界时不会误映射到其它段落', () => {
  const bad = { para: 999, start: 1000, end: 2000, endPara: 999 };
  assert.equal(cueParagraph(bad, script), undefined);
  assert.equal(cueParagraphIndex(bad, script), 999);
});
