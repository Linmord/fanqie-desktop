import type { NarrationCue, NarrationParagraph } from '@/types';

/**
 * cue.para 既可能是稿内 index，也可能是 XHTML 原始 idx；
 * 优先按两种编号查找，最后退回 cue.para。
 */
export function cueParagraph(
  cue: NarrationCue,
  script: NarrationParagraph[],
): NarrationParagraph | undefined {
  return script.find((item) =>
    item.idx === cue.para
    || item.index === cue.para
    || item.idx === cue.endPara
    || item.index === cue.endPara);
}

/**
 * 只按 cue.start/end 找当前字幕窗口。
 * start_para_off/end_para_off 与口播稿切段不一致，不参与任何判断。
 */
export function activeNarrationCue(
  cues: NarrationCue[],
  ms: number,
): NarrationCue | undefined {
  let active: NarrationCue | undefined;
  let activeStart = -Infinity;
  for (const cue of cues) {
    if (ms >= cue.start && ms < cue.end && cue.start >= activeStart) {
      active = cue;
      activeStart = cue.start;
    }
  }
  return active;
}

/** cue.para/endPara 对应脚本的 index 或原始 idx；返回稿内顺序 index。 */
export function cueParagraphIndex(
  cue: NarrationCue,
  script: NarrationParagraph[],
): number {
  return cueParagraph(cue, script)?.index ?? cue.para;
}

/** 某一脚本段落的第一条 cue，用于点击整段跳转。 */
export function firstCueForParagraph(
  cues: NarrationCue[],
  script: NarrationParagraph[],
  paraIndex: number,
): NarrationCue | undefined {
  return cues.find((cue) => cueParagraphIndex(cue, script) === paraIndex);
}
