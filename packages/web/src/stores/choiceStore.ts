// Choose one of a list in a modal (spec/14 § Choice modal). Every "pick one of
// these" a menu used to open as a nested submenu opens here instead: a menu
// row runs an action, a list of choices is a modal.

import { create } from 'zustand';

export interface ChoiceOption {
  id: string;
  label: string;
  /** Heading drawn above this option when it differs from the one before. */
  section?: string;
  /** The current choice: drawn semibold with a tick. */
  current?: boolean;
}

export interface ChoiceOptions {
  title: string;
  /** What is being moved or set, under the title. */
  subtitle?: string;
  options: ChoiceOption[];
  /** A filter field over the options. With `createLabel`, a typed name can also be created. */
  search?: { placeholder: string; createLabel?: (query: string) => string };
  /** A row after the options that asks for something new, e.g. "New task…". */
  addLabel?: string;
  /** Buttons on the left of Cancel, e.g. "Take out of task". */
  actions?: Array<{ id: string; label: string }>;
}

export type ChoiceResult =
  | { kind: 'option'; id: string }
  | { kind: 'action'; id: string }
  | { kind: 'create'; name: string }
  | { kind: 'add' }
  | null;

export interface ChoiceDialog extends ChoiceOptions {
  id: string;
}

interface ChoiceState {
  dialog: ChoiceDialog | null;
  choose(opts: ChoiceOptions): Promise<ChoiceResult>;
  resolve(result: ChoiceResult): void;
}

let pending: ((r: ChoiceResult) => void) | null = null;

export const useChoiceStore = create<ChoiceState>((set) => ({
  dialog: null,
  choose(opts) {
    // One at a time: a new one cancels any still open.
    if (pending) {
      const prev = pending;
      pending = null;
      prev(null);
    }
    return new Promise<ChoiceResult>((resolve) => {
      pending = resolve;
      set({ dialog: { ...opts, id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}` } });
    });
  },
  resolve(result) {
    const r = pending;
    pending = null;
    set({ dialog: null });
    if (r) r(result);
  },
}));

/** Open a choice modal; resolves with what was picked, or null when cancelled. */
export function choose(opts: ChoiceOptions): Promise<ChoiceResult> {
  return useChoiceStore.getState().choose(opts);
}
