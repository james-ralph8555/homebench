/** Questions before something that cannot be undone, shown by `components/ConfirmDialog.tsx`. */

export interface Confirmation {
  title: string;
  description: string;
  /** Label of the button that goes ahead */
  action: string;
}

interface OpenConfirmation extends Confirmation {
  answer: (isConfirmed: boolean) => void;
}

let current: OpenConfirmation | null = null;
const listeners = new Set<() => void>();

function show(next: OpenConfirmation | null): void {
  current = next;
  listeners.forEach((listener) => listener());
}

/** Ask, and resolve to whether to go ahead. */
export function confirmAction(confirmation: Confirmation): Promise<boolean> {
  current?.answer(false);
  return new Promise((resolve) => {
    show({
      ...confirmation,
      answer: (isConfirmed) => {
        show(null);
        resolve(isConfirmed);
      },
    });
  });
}

export function getConfirmation(): OpenConfirmation | null {
  return current;
}

export function subscribeToConfirmation(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
