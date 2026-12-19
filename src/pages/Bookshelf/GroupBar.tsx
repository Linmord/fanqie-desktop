import { useState } from 'react';
import { Dropdown, Input, Modal } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { useShelfGroups } from '@/stores/shelfGroups';
import type { BookshelfItem } from '@/types';
import { KIND_LABELS, KIND_ORDER, type ShelfKind } from './kinds';

/** 「未分组」这一栏在 URL 里的值；空串是「全部」 */
export const UNGROUPED = '_none';
/** 「有更新」这一栏在 URL 里的值；只在存在更新书籍时渲染 */
export const UPDATED = '_update';

/** 输入分组名的小弹窗：返回 [弹出它的函数, 要渲染的弹窗] */
export function useNamePrompt() {
  const [state, setState] = useState<{ title: string; value: string; onOk: (name: string) => void } | null>(null);
  const submit = () => {
    const name = state?.value.trim();
    if (!state || !name) return;
    state.onOk(name);
    setState(null);
  };
  const ask = (title: string, value: string, onOk: (name: string) => void) => setState({ title, value, onOk });
  const modal = (
    <Modal
      open={!!state}
      title={state?.title}
      onCancel={() => setState(null)}
      onOk={submit}
      okButtonProps={{ disabled: !state?.value.trim() }}
      width={360}
      centered
      destroyOnHidden
    >
      <Input
        autoFocus
        maxLength={20}
        placeholder="分组名称"
        value={state?.value}
        onChange={(e) => setState((s) => s && { ...s, value: e.target.value })}
        onPressEnter={submit}
      />
    </Modal>
  );
  return [ask, modal] as const;
}

interface Props {
  items: BookshelfItem[];
  /** 当前选中的分组：'' 全部，UNGROUPED 未分组，其余为分组 id */
  active: string;
  onSelect: (group: string) => void;
  /** 有更新且尚未读完的书数量；0 时隐藏虚拟分组 */
  updateCount: number;
  /** 按类型筛选（小说 / 听书 / 漫画 / 短剧），空串是全部 */
  kind: '' | ShelfKind;
  kindCounts: Record<ShelfKind, number>;
  onKind: (kind: '' | ShelfKind) => void;
  ask: ReturnType<typeof useNamePrompt>[0];
}

/** 书架上方的分组栏：点选筛选，右键分组可重命名、删除 */
export default function GroupBar({ items, active, onSelect, updateCount, kind, kindCounts, onKind, ask }: Props) {
  const { groups, books, create, rename, remove } = useShelfGroups();
  const count = (id: string) => items.filter((i) => (books[i.book.id] || UNGROUPED) === id).length;

  const chip = (label: string, n: number, on: boolean, onClick: () => void) => (
    <button className={`category-tab${on ? ' active' : ''}`} onClick={onClick}>
      {label}
      {n > 0 && <span className="tab-count">{n}</span>}
    </button>
  );

  return (
    <div className="category-tabs shelf-groups">
      {chip('全部', items.length, !active && !kind, () => onKind(''))}
      {updateCount > 0 && chip('有更新', updateCount, active === UPDATED, () => onSelect(UPDATED))}
      {KIND_ORDER.map((k) => chip(
        KIND_LABELS[k],
        kindCounts[k],
        kind === k,
        () => onKind(kind === k ? '' : k),
      ))}
      {groups.map((g) => (
        <Dropdown
          key={g.id}
          trigger={['contextMenu']}
          menu={{
            items: [
              { key: 'rename', label: '重命名' },
              { key: 'remove', label: '删除分组', danger: true },
            ],
            onClick: ({ key }) => {
              if (key === 'rename') ask('重命名分组', g.name, (name) => rename(g.id, name));
              else {
                remove(g.id);
                if (active === g.id) onSelect('');
              }
            },
          }}
        >
          {chip(g.name, count(g.id), active === g.id, () => onSelect(g.id))}
        </Dropdown>
      ))}
      {groups.length > 0 && chip('未分组', count(UNGROUPED), active === UNGROUPED, () => onSelect(UNGROUPED))}
      <button
        className="category-tab group-add"
        onClick={() => ask('新建分组', '', async (name) => onSelect(await create(name)))}
      >
        <PlusOutlined /> 新建分组
      </button>
      {groups.length > 0 && <span className="group-hint">右键书籍可移到分组，右键分组可重命名或删除</span>}
    </div>
  );
}
