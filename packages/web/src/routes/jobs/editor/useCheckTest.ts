// "Test check": run the check once on its host and keep what it said until the
// check changes. The answer belongs to the check it was asked about, so an edit to
// the command or to where it runs makes it disappear without anyone clearing it.
// It is kept per job, so the expanded prompt tab offers the same sample values.

import { useCallback, useMemo } from 'react';
import { create } from 'zustand';
import { gateTestView, type GateTestView } from '@patch/client';
import type { JobGate } from '@patch/wire/jobs';
import { api } from '../../../api/rest.js';
import { describeApiError } from './describeApiError.js';

interface Answer {
  /** The check this answers. */
  asked: string;
  view: GateTestView;
  /** What the check printed, when it answered at all. */
  stdout: string | null;
}

interface Store {
  answers: Record<string, Answer>;
  running: Record<string, boolean>;
}

const useStore = create<Store>(() => ({ answers: {}, running: {} }));

export interface CheckTest {
  /** What the last test of the CURRENT check said; null when there is none, or the check has changed since. */
  view: GateTestView | null;
  stdout: string | null;
  running: boolean;
  run(): void;
}

const keyOf = (gate: JobGate): string => JSON.stringify(gate);

export function useCheckTest(jobId: string, gate: JobGate | null): CheckTest {
  const answer = useStore((s) => s.answers[jobId]);
  const running = useStore((s) => s.running[jobId] ?? false);
  const key = gate ? keyOf(gate) : null;

  const run = useCallback(() => {
    if (!gate) return;
    const asked = keyOf(gate);
    const put = (a: Answer | null, on: boolean): void =>
      useStore.setState((s) => ({
        answers: a ? { ...s.answers, [jobId]: a } : s.answers,
        running: { ...s.running, [jobId]: on },
      }));
    put(null, true);
    api
      .testGate({ gate })
      .then((r) => put({ asked, view: gateTestView(r), stdout: r.stdout }, false))
      // The server's own words, never only "refused".
      .catch((e: unknown) =>
        put(
          {
            asked,
            view: { state: 'broken', title: 'Check broke', text: describeApiError(e) },
            stdout: null,
          },
          false,
        ),
      );
  }, [gate, jobId]);

  return useMemo(() => {
    const current = answer && answer.asked === key ? answer : null;
    return { view: current?.view ?? null, stdout: current?.stdout ?? null, running, run };
  }, [answer, key, running, run]);
}
