// What a field shows while it is being edited: the typed text, until it is
// committed. Committing a value that does not validate says why and puts the
// saved value back; a refused save puts it back too. The saved value is the
// only one the page ever holds.

import { useState } from 'react';
import type { Validation } from '@patch/wire/settings';

export interface Draft {
  /** The text in the field. */
  text: string;
  /** Why the last commit was not sent; cleared by the next edit. */
  problem: string | null;
  edit(text: string): void;
  commit(): void;
}

export function useDraft<V>(
  saved: string,
  validate: (text: string) => Validation<V>,
  save: (value: V) => Promise<boolean>,
  same: (value: V) => boolean,
): Draft {
  const [typed, setTyped] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  return {
    text: typed ?? saved,
    problem,
    edit(text) {
      setTyped(text);
      setProblem(null);
    },
    commit() {
      if (typed === null) return;
      const result = validate(typed);
      if (!result.ok) {
        setTyped(null);
        setProblem(result.message);
        return;
      }
      if (same(result.value)) {
        setTyped(null);
        return;
      }
      void save(result.value).then(() => setTyped(null));
    },
  };
}
