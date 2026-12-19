import type { ReactNode } from 'react';
import { create } from 'zustand';

export type MessageToastTone = 'info' | 'success' | 'warning' | 'error' | 'update';
export const DEFAULT_MESSAGE_TOAST_DURATION = 5000;

export interface MessageToastAction {
  label: string;
  href?: string;
  onClick?: () => void;
}

export interface MessageToastOptions {
  id?: string;
  tone?: MessageToastTone;
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: MessageToastAction;
  duration?: number;
}

export interface MessageToastItem extends MessageToastOptions {
  id: string;
  token: number;
  duration: number;
}

interface MessageToastState {
  items: MessageToastItem[];
  show: (options: MessageToastOptions) => string;
  dismiss: (id: string) => void;
}

let tokenSeq = 0;

export const useMessageToast = create<MessageToastState>((set) => ({
  items: [],
  show: (options) => {
    tokenSeq += 1;
    const id = options.id || `message-toast-${tokenSeq}`;
    const item: MessageToastItem = {
      ...options,
      id,
      token: tokenSeq,
      duration: options.duration ?? DEFAULT_MESSAGE_TOAST_DURATION,
    };
    set((state) => ({
      items: [...state.items.filter((current) => current.id !== id), item].slice(-3),
    }));
    return id;
  },
  dismiss: (id) =>
    set((state) => ({
      items: state.items.filter((item) => item.id !== id),
    })),
}));

export function showMessageToast(options: MessageToastOptions): string {
  return useMessageToast.getState().show(options);
}

export function dismissMessageToast(id: string) {
  useMessageToast.getState().dismiss(id);
}
