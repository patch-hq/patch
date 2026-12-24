// The job editor tab: /jobs/new and /jobs/:id. One form, no wizard; the draft
// it edits lives in the draft store so the prompt tab can edit the same one.

import { NotSentChanges } from '../../../chat/timeline/DeliveryStatus.js';
import { useRef, useState, type JSX } from 'react';
import { formatDateTime } from '../../../lib/formatDateTime.js';
import { useSaveHotkey } from '../../../lib/useSaveHotkey.js';
import { UNSAVED_BADGE_LABEL } from '../../../lib/unsavedChanges.js';
import { useJobDraftStore } from '../../../stores/jobDraftStore.js';
import { useTabDirty } from '../useTabDirty.js';
import { ActionBar } from './ActionBar.js';
import { IdentityRow } from './IdentityRow.js';
import { InstructionsSection } from './InstructionsSection.js';
import { MoreOptions } from './MoreOptions.js';
import { WhatSection } from './WhatSection.js';
import { WhenSection } from './WhenSection.js';
import { useJobDraft } from './useJobDraft.js';
import { useSaveJob } from './useSaveJob.js';
import { NEW_JOB_ID } from '@patch/client';
import { LoadState } from '../../../components/LoadState.js';
import { Tag } from '../../../components/Tag.js';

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
  const { draft, jobs, dirty, problems, update } = state;
  const isNew = jobId === NEW_JOB_ID;
  const { save, test, remove } = useSaveJob(tabId, draft, dirty);
  const [attempted, setAttempted] = useState(false);

  useTabDirty(tabId, dirty);

  // A new job is not nagged about what it has not been given yet; what is being
  // typed into the schedule box is judged at once, as it decides what the box offers.
  // A new address, just chosen, is not told its name is missing until a save is tried.
  const { address: unnamed, ...rest } = problems;
  const shown =
    isNew && !attempted
      ? problems.schedule
        ? { schedule: problems.schedule }
        : {}
      : attempted || !unnamed
        ? problems
        : rest;
  const sections = { draft, update, problems: shown };
  const reloadKey = `${jobId}:${draft.base?.updatedAt ?? 0}`;
  const { base } = draft;

  function submit(): void {
    if (save.isPending) return;
    if (Object.keys(problems).length > 0) {
      setAttempted(true);
      return;
    }
    save.mutate();
  }

  const formRef = useRef<HTMLFormElement>(null);
  useSaveHotkey(focused, submit, formRef);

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
        <div className="je-body">
          {dirty || base?.oneOff || base?.expiredAt !== undefined ? (
            <header className="je-head">
              {dirty ? (
                <span className="unsaved-chip" data-testid="job-editor-unsaved" role="status">
                  {UNSAVED_BADGE_LABEL}
                </span>
              ) : null}
              {base?.oneOff ? (
                <Tag data-testid="job-editor-oneoff" title="Disables after one successful fire">
                  One-off
                </Tag>
              ) : null}
              {base?.expiredAt !== undefined ? (
                <Tag
                  data-testid="job-editor-expired"
                  title={`Expired ${formatDateTime(base.expiredAt)}; enable to fire once more`}
                >
                  Expired
                </Tag>
              ) : null}
            </header>
          ) : null}
          {base?.problem ? (
            <p className="je-error" role="alert" data-testid="job-problem">
              {base.problem}
            </p>
          ) : null}
          <IdentityRow {...sections} jobs={jobs} />
          <WhenSection {...sections} jobs={jobs} />
          <WhatSection {...sections} reloadKey={reloadKey} />
          <InstructionsSection {...sections} />
          <MoreOptions {...sections} reloadKey={reloadKey} />
        </div>
        <ActionBar
          isNew={isNew}
          saving={save.isPending}
          testing={test.isPending}
          onTest={() => test.mutate()}
          onDelete={() => remove.mutate()}
        />
      </form>
    </main>
  );
}
