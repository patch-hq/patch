// What every part of the job form reads: the draft and how to change it, the account's zone and the
// clock, the problems found on save, and the one test of the check. Held in one place so the parts
// stay small and the screen only has to build it.

import React from 'react';
import {
  gateTestView,
  type FormContext,
  type GateTestView,
  type JobDraft,
  type Problems,
} from '@patch/client';
import type { Job, JobGateTestResult, WebhookAddressView, WebhookLast } from '@patch/wire/jobs';
import { api } from '../../api/rest';

export type Update = (change: (d: JobDraft) => JobDraft) => void;

export interface GateTest {
  /** The latest result for the check as it is now; null once the check is edited, or before any test. */
  view: GateTestView | null;
  /** What the check printed, for the Insert value list. */
  stdout: string | null;
  busy: boolean;
  run: () => void;
}

export interface Lookups {
  jobs: readonly Job[];
  addresses: readonly WebhookAddressView[];
  models: Array<{ id: string; label: string }>;
  skills: { skills: string[]; paths: Record<string, string> | undefined };
  skillScope: { hostId: string; folder: string };
}

export interface FormValue {
  draft: JobDraft;
  update: Update;
  ctx: FormContext;
  problems: Problems;
  /** Where each field sits, so the first problem can be scrolled to. */
  place: (key: string, node: unknown) => void;
  lookups: Lookups;
  /** The host and folder a job placed nowhere starts on. */
  where: { hostId: string; folder: string };
  /** The last request the job's address received, for the Insert value list. */
  last: WebhookLast | undefined;
  test: GateTest;
  /** The More options section is open; a problem inside it opens it. */
  moreOpen: boolean;
  setMoreOpen: (open: boolean) => void;
}

const Context = React.createContext<FormValue | null>(null);
export const FormProvider = Context.Provider;

export function useForm(): FormValue {
  const v = React.useContext(Context);
  if (v === null) throw new Error('useForm outside the job form');
  return v;
}

const keyOf = (d: JobDraft): string =>
  d.gate === null ? '' : JSON.stringify([d.gate.hostId, d.gate.folder, d.gate.command]);

/** Run the check once on its host without saving anything; an edit to the check clears the result. */
export function useGateTest(draft: JobDraft): GateTest {
  const [done, setDone] = React.useState<{
    key: string;
    result: JobGateTestResult | null;
    failure: string | null;
  } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const now = keyOf(draft);
  const gate = draft.gate;
  const run = React.useCallback((): void => {
    if (gate === null) return;
    const key = keyOf(draft);
    // The server would only say "invalid body"; say what is missing.
    const missing =
      gate.command.trim() === ''
        ? 'Write the check first.'
        : gate.folder.trim() === ''
          ? 'Choose a folder first.'
          : null;
    if (missing !== null) {
      setDone({ key, result: null, failure: missing });
      return;
    }
    setBusy(true);
    api
      .testGate({ gate })
      .then((result) => setDone({ key, result, failure: null }))
      // The server's own words, never a bare "refused".
      .catch((e: unknown) =>
        setDone({ key, result: null, failure: e instanceof Error ? e.message : String(e) }),
      )
      .finally(() => setBusy(false));
  }, [gate, draft]);
  const fresh = done !== null && done.key === now ? done : null;
  const view: GateTestView | null =
    fresh === null
      ? null
      : fresh.result !== null
        ? gateTestView(fresh.result)
        : { state: 'broken', title: 'Check broke', text: fresh.failure ?? '' };
  return { view, stdout: fresh?.result?.stdout ?? null, busy, run };
}
