import { create } from 'zustand';

export type Toast = { id: number; title: string; message?: string; emoji?: string };

/** One short banner at the top of the screen, e.g. "Added to your bag". */
export const useToast = create<{ toast: Toast | null; show: (t: Omit<Toast, 'id'>) => void; hide: () => void }>()((set) => ({
  toast: null,
  show: (t) => set({ toast: { ...t, id: Date.now() } }),
  hide: () => set({ toast: null }),
}));

export const toast = (t: Omit<Toast, 'id'>) => useToast.getState().show(t);
