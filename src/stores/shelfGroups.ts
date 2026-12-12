import { create } from 'zustand';
import type { ShelfGroups } from '@/types';
import * as api from '@/services/api';

interface ShelfGroupsState extends ShelfGroups {
  load: () => Promise<void>;
  /** 新建分组，返回它的 id */
  create: (name: string) => Promise<string>;
  rename: (id: string, name: string) => Promise<void>;
  /** 删掉分组，里面的书回到未分组 */
  remove: (id: string) => Promise<void>;
  /** groupId 为空表示移出分组 */
  move: (bookId: string, groupId: string) => Promise<void>;
}

export const useShelfGroups = create<ShelfGroupsState>((set, get) => {
  // 先改界面再落盘
  const save = async (next: ShelfGroups) => {
    set(next);
    await api.saveShelfGroups(next);
  };

  return {
    groups: [],
    books: {},

    load: async () => set(await api.getShelfGroups()),

    create: async (name) => {
      const id = Date.now().toString(36);
      await save({ groups: [...get().groups, { id, name }], books: get().books });
      return id;
    },

    rename: (id, name) => save({ groups: get().groups.map((g) => (g.id === id ? { ...g, name } : g)), books: get().books }),

    remove: (id) =>
      save({
        groups: get().groups.filter((g) => g.id !== id),
        books: Object.fromEntries(Object.entries(get().books).filter(([, g]) => g !== id)),
      }),

    move: (bookId, groupId) => {
      const books = { ...get().books };
      if (groupId) books[bookId] = groupId;
      else delete books[bookId];
      return save({ groups: get().groups, books });
    },
  };
});
