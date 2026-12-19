export const RECOMMENDATION_ROOT_KEY = '__recommendation_root__';

export interface AppNavEntry {
  key: string;
  href: string;
  /** React Router 在 window.history.state.idx 里维护的原生历史位置 */
  historyIdx?: number;
  /** 直接打开深链时补出来的推荐页起点，不在浏览器历史里 */
  synthetic?: boolean;
}

export type NavHistoryAction = 'POP' | 'PUSH' | 'REPLACE';

export function isRecommendationHref(href: string): boolean {
  const path = String(href || '').split(/[?#]/, 1)[0];
  return path === '/';
}

export function createRecommendationRoot(): AppNavEntry {
  return { key: RECOMMENDATION_ROOT_KEY, href: '/', synthetic: true };
}

export function previousNavEntry(stack: AppNavEntry[]): AppNavEntry | null {
  return stack.length >= 2 ? stack[stack.length - 2] : null;
}

export function initialNavStack(current: AppNavEntry): AppNavEntry[] {
  if (isRecommendationHref(current.href)) {
    return [{ ...current, synthetic: false }];
  }
  return [createRecommendationRoot(), { ...current }];
}

/**
 * 维护应用的逻辑页面栈。
 *
 * - 推荐页（/）永远是起点：到达推荐页直接把栈收成只有它自己；
 * - 普通前进/替换按浏览器历史同步；
 * - POP 优先匹配上一项（后退），匹配不到再判断是前进还是回退到了起点之外。
 */
export function reduceNavStack(
  stack: AppNavEntry[],
  current: AppNavEntry,
  action: NavHistoryAction,
): AppNavEntry[] {
  if (!stack.length) return initialNavStack(current);
  const top = stack[stack.length - 1];

  if (top.key === current.key) {
    if (top.href === current.href) return stack;
    return [...stack.slice(0, -1), current];
  }
  if (isRecommendationHref(current.href)) {
    return [{ ...current, synthetic: false }];
  }
  if (action === 'REPLACE') {
    return [...stack.slice(0, -1), current];
  }
  if (action === 'POP') {
    const previous = previousNavEntry(stack);
    if (previous && previous.key === current.key) {
      return stack.slice(0, -1);
    }
    const existing = stack.findIndex((entry) => entry.key === current.key);
    if (existing >= 0) {
      return stack.slice(0, existing + 1);
    }
    // 原生回退跨过推荐页起点后，把上一页收成合成的起点，保证再次返回仍回推荐。
    if (
      typeof top.historyIdx === 'number' &&
      typeof current.historyIdx === 'number' &&
      current.historyIdx < top.historyIdx
    ) {
      return [createRecommendationRoot(), current];
    }
    return [...stack, current];
  }
  // PUSH：连点同一个入口不叠重复层，免得出现一次“返回却原地不动”。
  if (top.href === current.href) {
    return [...stack.slice(0, -1), current];
  }
  return [...stack, current];
}
