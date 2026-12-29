// A job's prompt, full height. It edits the same draft as the editor tab, so
// nothing is saved here: Done goes back to the editor, which saves.

import type { JSX } from 'react';
import { LoadState } from '../../../components/LoadState.js';
import { PromptEditor } from '../../../components/PromptEditor.js';
import { openRef } from '../../../lib/open.js';
import { useLayoutStore } from '../../../stores/layoutStore.js';
import { useJobDraft } from '../editor/useJobDraft.js';
import { useValueContext } from '../editor/useValueContext.js';
import { usePreference, withAction } from '@patch/client';

export function PromptTab({ jobId }: { jobId: string }): JSX.Element {
  return (
    <main className="je je-prompt" data-testid="job-prompt-tab" data-job={jobId}>
      <Prompt jobId={jobId} />
    </main>
  );
}

function Prompt({ jobId }: { jobId: string }): JSX.Element {
  const state = useJobDraft(jobId);
  if (state.status === 'loading') {
    return <LoadState view={state.view} failed={{ text: state.message }} onRetry={state.retry} />;
  }
  if (state.status === 'missing') return <p className="je-note">This job no longer exists.</p>;
  return <Loaded jobId={jobId} state={state} />;
}

function Loaded({
  jobId,
  state,
}: {
  jobId: string;
  state: Extract<ReturnType<typeof useJobDraft>, { status: 'ready' }>;
}): JSX.Element {
  const { draft, update, last } = state;
  const { action } = draft;
  const zone = usePreference((p) => p.timezone);
  const values = useValueContext(draft, last, zone);
  const done = (): void => {
    openRef({ kind: 'job', jobId });
    void useLayoutStore.getState().closeWhere((r) => r.kind === 'jobPrompt' && r.jobId === jobId);
  };
  return (
    <>
      <header className="je-prompt-head">
        <h1>{draft.name || 'New job'} prompt</h1>
        <button
          type="button"
          className="btn btn-primary btn-lg"
          data-testid="job-prompt-done"
          onClick={done}
        >
          Done
        </button>
      </header>
      {action.type === 'script' ? (
        <p className="je-note">A script has no prompt.</p>
      ) : (
        <PromptEditor
          value={action.prompt ?? ''}
          onChange={(prompt) => update((d) => withAction(d, { prompt }))}
          testid="job-prompt"
          rows={30}
          values={values}
        />
      )}
    </>
  );
}
