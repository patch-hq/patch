import type { JSX } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { Job } from '@patch/wire/jobs';
import { runningMode, skipsWhenRunning, type JobDraft } from '@patch/client';
import { ActiveTimeRows } from './ActiveTimeRows.js';
import { ChatRows } from './ChatRows.js';
import type { SectionProps } from './Field.js';
import { OrganiseRows } from './OrganiseRows.js';
import { RunningRows } from './RunningRows.js';

/**
 * What is set in More options, in a few words, so the closed heading still says
 * something: "Days, hours, dates, same chat". Only what differs from a plain job.
 */
export function moreSummary(draft: JobDraft): string {
  const { action, window: w } = draft;
  const chat = action.type === 'spawn' || action.type === 'continue' ? action : null;
  const words: string[] = [];
  if (!draft.oneOff) {
    if (w?.days) words.push('days');
    if (w && !(w.start === '00:00' && w.end === '23:59')) words.push('hours');
    if (draft.dates.start !== null || draft.dates.stop !== null) words.push('dates');
    // What a plain job of this kind does needs no mention.
    const mode = runningMode(draft);
    const skips = skipsWhenRunning(draft);
    if (mode !== (skips ? 'queue' : 'parallel')) {
      if (mode === 'append') words.push('same chat');
      else if (mode === 'parallel') words.push('start another');
      else words.push(skips ? 'skip' : 'queue');
    }
  }
  if (chat?.permissionMode !== undefined) words.push('permissions');
  if (chat?.notifyOnComplete === false) words.push('no notification');
  if (chat?.startHidden === true) words.push('hidden');
  if (draft.group !== '') words.push('group');
  const text = words.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

type Props = SectionProps & { jobs: readonly Job[]; open: boolean; setOpen(next: boolean): void };

/** The rarely changed settings, closed until asked for. A one-off has no active time and no overlapping runs. */
export function MoreOptions(props: Props): JSX.Element {
  const { draft, open, setOpen } = props;
  const Chevron = open ? ChevronDown : ChevronRight;
  const summary = moreSummary(draft);
  return (
    <section className="jf-more" data-testid="job-more" data-open={open}>
      <button
        type="button"
        className="jf-more-head"
        aria-expanded={open}
        data-testid="job-more-toggle"
        onClick={() => setOpen(!open)}
      >
        <Chevron size={18} aria-hidden />
        <h2>More options</h2>
        {!open && summary ? <span className="jf-more-sum">{summary}</span> : null}
      </button>
      {open ? (
        <div data-testid="more-body">
          {draft.oneOff ? null : (
            <>
              <ActiveTimeRows {...props} />
              <RunningRows {...props} />
            </>
          )}
          <ChatRows {...props} />
          <OrganiseRows {...props} />
        </div>
      ) : null}
    </section>
  );
}
