import { createSignal } from '../connection/signal.js';

/** A change the server took, with its answer; `gone` when the server says what it applies to no longer exists. */
export interface ChangeLanded {
  name: string;
  body: unknown;
  answer: unknown;
  gone: boolean;
}

export const changeLanded = createSignal<ChangeLanded>();
