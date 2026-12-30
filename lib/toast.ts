/** Short-lived notifications, shown by `components/Toaster.tsx`. */

export interface Toast {
  id: number;
  title: string;
  description?: string;
  variant?: 'success' | 'error';
  action?: { label: string; onClick: () => void };
}

const MAX_VISIBLE = 4;

let toasts: readonly Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function update(next: readonly Toast[]): void {
  toasts = next;
  listeners.forEach((listener) => listener());
}

export function toast(options: Omit<Toast, 'id'>): void {
  update([...toasts, { ...options, id: nextId++ }].slice(-MAX_VISIBLE));
}

export function dismissToast(id: number): void {
  update(toasts.filter((item) => item.id !== id));
}

export function getToasts(): readonly Toast[] {
  return toasts;
}

export function subscribeToToasts(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
