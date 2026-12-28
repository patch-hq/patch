// The job editor tab: /jobs/new and /jobs/:id. One form, no wizard; the draft
// it edits lives in the draft store so the prompt tab can edit the same one.
// Layout, order and wording are the design's (spec/14 § Jobs view).

import { NotSentChanges } from '../../../chat/timeline/DeliveryStatus.js';
import { useEffect, useRef, useState, type JSX } from 'react';
import { formatDateTime } from '../../../lib/formatDateTime.js';
import { useSaveHotkey } from '../../../lib/useSaveHotkey.js';
import { UNSAVED_BADGE_LABEL } from '../../../lib/unsavedChanges.js';
import { useJobDraftStore } from '../../../stores/jobDraftStore.js';
import { useTabDirty } from '../useTabDirty.js';
import { ActionBar } from './ActionBar.js';
import { InstructionsSection } from './InstructionsSection.js';
import { MoreOptions } from './MoreOptions.js';
import { TitleInput } from './TitleInput.js';
import { WhatSection } from './WhatSection.js';
import { WhenSection } from './WhenSection.js';
import { useJobDraft } from './useJobDraft.js';
import { useSaveJob } from './useSaveJob.js';
import { NEW_JOB_ID, type Problems } from '@patch/client';
import { LoadState } from '../../../components/LoadState.js';
import { Tag } from '../../../components/Tag.js';

/** Problems that sit inside More options: a refused save opens it. */
const IN_MORE: ReadonlyArray<keyof Problems> = [
  'group',
  'dates',
  'window',
  'days',
  'hours',
  'queueKey',
  'concurrency',
  'queueing',
];

/** What Test check cannot do without: the check, and somewhere to run it. */
const CHECK_NEEDS = ['gate', 'folder'] as const;

/** Problems some field of the form shows; the rest (a stored goal, say) are listed at the top. */
const PLACED: ReadonlyArray<keyof Problems> = [
  'name',
  'schedule',
  'webhook',
  'address',
  'follows',
  'filter',
  'folder',
  'chat',
  'instructions',
  'command',
  'model',
  'gate',
  'when',
  'every',
  ...IN_MORE,
];

export function JobEditorTab({
  jobId,
  tabId,
  focused,
}: {
  jobId: string;
  tabId: string;
  focused: boolean;
}): JSX.Element {
  const state = useJobDraft(jobId);
  if (state.status === 'loading') {
    return <LoadState view={state.view} failed={{ text: state.message }} onRetry={state.retry} />;
  }
  if (state.status === 'missing') return <Missing jobId={jobId} onDiscard={state.discard} />;
  return <Editor jobId={jobId} tabId={tabId} focused={focused} state={state} />;
}

function Missing({ jobId, onDiscard }: { jobId: string; onDiscard(): void }): JSX.Element {
  const hasDraft = useJobDraftStore((s) => jobId in s.drafts);
  return (
    <div className="je-note" data-testid="job-missing">
      <p>This job no longer exists.</p>
      {hasDraft ? (
        <button type="button" className="btn btn-lg" onClick={onDiscard}>
          Discard unsaved changes
        </button>
      ) : null}
    </div>
  );
}

function Editor({
  jobId,
  tabId,
  focused,
  state,
}: {
  jobId: string;
  tabId: string;
  focused: boolean;
  state: Extract<ReturnType<typeof useJobDraft>, { status: 'ready' }>;
}): JSX.Element {
  const { draft, jobs, dirty, problems, update, ctx, last } = state;
  const isNew = jobId === NEW_JOB_ID;
  const { save, test, remove } = useSaveJob(tabId, draft, dirty);
  const [attempted, setAttempted] = useState(false);
  // Test check was pressed: from then on, what the check needs to run is judged as it is typed.
  const [checkTried, setCheckTried] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  // Bumped by a refused save: the first problem is scrolled to once More options has opened.
  const [refused, setRefused] = useState(0);

  useTabDirty(tabId, dirty);

  // A new job is not nagged about what it has not been given yet; what is being typed into
  // the schedule box or the date is judged at once, as it decides what the form offers.
  // A new address, just chosen, is not told its name is missing until a save is tried.
  const { address: unnamed, ...rest } = problems;
  const asYouGo: Problems = {};
  const judged = ['schedule', 'when', 'every', ...(checkTried ? CHECK_NEEDS : [])] as const;
  for (const k of judged) {
    if (problems[k]) asYouGo[k] = problems[k];
  }
  const shown: Problems = isNew && !attempted ? asYouGo : attempted || !unnamed ? problems : rest;
  const sections = { draft, update, problems: shown, ctx, last };
  const reloadKey = `${jobId}:${draft.base?.updatedAt ?? 0}`;
  const { base } = draft;
  const loose = (Object.keys(shown) as Array<keyof Problems>).filter((k) => !PLACED.includes(k));

  function submit(): void {
    if (save.isPending) return;
    if (Object.keys(problems).length > 0) {
      setAttempted(true);
      if (IN_MORE.some((k) => problems[k] !== undefined)) setMoreOpen(true);
      setRefused((n) => n + 1);
      return;
    }
    save.mutate();
  }

  function canTest(): boolean {
    setCheckTried(true);
    if (!CHECK_NEEDS.some((k) => problems[k])) return true;
    setRefused((n) => n + 1);
    return false;
  }

  const formRef = useRef<HTMLFormElement>(null);
  useSaveHotkey(focused, submit, formRef);

  useEffect(() => {
    if (refused === 0) return;
    formRef.current?.querySelector('.jf-problem')?.scrollIntoView({ block: 'center' });
  }, [refused]);

  return (
    <main className="je" data-testid="job-editor">
      <NotSentChanges lane={jobId} />
      <form
        ref={formRef}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {/* Always there, so the badge comes and goes without moving the form. */}
        <header className="je-head">
          {base?.expiredAt !== undefined ? (
            <Tag
              data-testid="job-editor-expired"
              title={`Expired ${formatDateTime(base.expiredAt)}; enable to fire once more`}
            >
              Expired
            </Tag>
          ) : null}
          {dirty ? (
            <span className="unsaved-chip" data-testid="job-editor-unsaved" role="status">
              {UNSAVED_BADGE_LABEL}
            </span>
          ) : null}
        </header>
        <div className="je-body jf">
          {base?.problem ? (
            <p className="jf-problem" role="alert" data-testid="job-problem">
              {base.problem}
            </p>
          ) : null}
          {loose.map((k) => (
            <p key={k} className="jf-problem" role="alert">
              {shown[k]}
            </p>
          ))}
          <TitleInput {...sections} />
          <WhenSection {...sections} jobs={jobs} reloadKey={reloadKey} canTest={canTest} />
          <WhatSection {...sections} reloadKey={reloadKey} />
          <InstructionsSection {...sections} />
          <MoreOptions {...sections} jobs={jobs} open={moreOpen} setOpen={setMoreOpen} />
        </div>
        <ActionBar
          isNew={isNew}
          saving={save.isPending}
          testing={test.isPending}
          started={test.isSuccess}
          onTest={() => test.mutate()}
          onDelete={() => remove.mutate()}
        />
      </form>
    </main>
  );
}
