/**
 * 正文按行拆成段落：去掉每段首尾的空白（trim 也会去掉全角空格），丢掉空行。
 * line 是原始行号，段评的 paraIdx 按它对应，清洗不会让段评错位。
 */
export function splitParagraphs(content: string): { text: string; line: number }[] {
  return content.split('\n').flatMap((raw, line) => {
    const text = raw.trim();
    return text ? [{ text, line }] : [];
  });
}

/**
 * 正文字数明显偏少：用于识别服务端/网络截断的半章。
 * 低于 5 段或不足 200 字判定为疑似截断，允许用户手动重拉。
 */
export function isShortContent(content: string): boolean {
  const lines = content.split('\n').filter((l) => l.trim());
  if (lines.length < 5) return true;
  let chars = 0;
  for (const l of lines) chars += l.trim().length;
  return chars < 200;
}
