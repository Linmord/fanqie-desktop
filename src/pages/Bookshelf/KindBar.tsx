import { KIND_LABELS, KIND_ORDER, type ShelfKind } from './kinds';

/**
 * 历史 / 离线的分类筛选条：全部 + 小说 / 听书 / 漫画 / 短剧。
 * 书架那边把同样的分类并进了分组栏，避免一行「全部」出现两次。
 */
export default function KindBar({ counts, total, active, onSelect }: {
  counts: Record<ShelfKind, number>;
  total: number;
  active: '' | ShelfKind;
  onSelect: (k: '' | ShelfKind) => void;
}) {
  const chip = (key: '' | ShelfKind, label: string, n: number) => (
    <button
      key={key || 'all'}
      className={`category-tab${active === key ? ' active' : ''}`}
      onClick={() => onSelect(active === key && key !== '' ? '' : key)}
    >
      {label}
      {n > 0 && <span className="tab-count">{n}</span>}
    </button>
  );
  return (
    <div className="category-tabs shelf-groups kind-bar">
      {chip('', '全部', total)}
      {KIND_ORDER.map((k) => chip(k, KIND_LABELS[k], counts[k]))}
    </div>
  );
}
