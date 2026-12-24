/** 页内浮窗 / 画中画分辨率菜单的纯逻辑。 */

/** 分辨率菜单的候选档位：等于页内浮窗那份「自动 + 各清晰度」。 */
export interface PipQualityOption {
  /** 传给 onQualityChange 的值，空字符串表示自动 */
  value: string;
  /** 按钮上的文案 */
  label: string;
  active: boolean;
}

export function buildPipQualityOptions(
  resolutions: { label: string }[] | undefined,
  quality: string,
  effectiveQuality: string,
): PipQualityOption[] {
  const auto = effectiveQuality ? `自动（${effectiveQuality}）` : '自动';
  const options: PipQualityOption[] = [{ value: '', label: auto, active: !quality }];
  const seen = new Set<string>();
  for (const item of resolutions || []) {
    const label = String(item?.label ?? '').trim();
    if (!label || seen.has(label.toLowerCase())) continue;
    seen.add(label.toLowerCase());
    options.push({
      value: label,
      label,
      active: !!quality && label.toLowerCase() === quality.toLowerCase(),
    });
  }
  // 用户选的档位不在当前片源的列表里（换集后片源降级）：仍然给一条，否则用户看不到自己在哪一档
  if (quality && !seen.has(quality.toLowerCase())) {
    options.push({ value: quality, label: quality, active: true });
  }
  return options;
}
