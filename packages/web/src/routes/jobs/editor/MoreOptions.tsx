import { useState, type JSX } from 'react';
import { ChevronDown } from 'lucide-react';
import type { JobDraft } from '../model/draft.js';
import type { Problems } from '../model/validate.js';
import { type SectionProps } from './Field.js';
import { MoreChat } from './moreChat.js';
import { MoreGate } from './moreGate.js';
import { MoreLimits } from './moreLimits.js';

const day = (iso: string): string =>
  new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/** One chip per setting that is not at its default, so a closed section still says what is set. */
export function optionChips(draft: JobDraft): string[] {
  const { action } = draft;
  const chat = action.type === 'spawn' || action.type === 'continue' ? action : null;
  const chips: Array<string | false | null | undefined> = [
    chat?.permissionMode !== undefined && `Permission ${chat.permissionMode}`,
    chat?.preferredAccountId !== undefined && 'Account',
    chat?.goals !== undefined && 'Goal',
    chat?.loop !== undefined && `Loop ${chat.loop.every}`,
    chat?.notifyOnComplete === false && 'Notify off',
    chat?.startHidden === true && 'Hidden',
    draft.dates.start !== null && `From ${day(draft.dates.start)}`,
    draft.dates.stop !== null && `Until ${day(draft.dates.stop)}`,
    draft.window !== null && `${draft.window.start}–${draft.window.end}`,
    draft.concurrency !== null && `Concurrency ${draft.concurrency}`,
    draft.timeoutMinutes !== null && `Timeout ${draft.timeoutMinutes}m`,
    draft.queueing !== null && `Queueing ${draft.queueing.mode}`,
    draft.oneOff && 'One-off',
    draft.wakeHost && 'Wake host',
    draft.gate !== null && 'Check command',
  ];
  return chips.filter((c): c is string => typeof c === 'string');
}

const HIDDEN_FIELDS: ReadonlyArray<keyof Problems> = [
  'dates',
  'window',
  'concurrency',
  'timeout',
  'queueing',
  'wakeHost',
  'gate',
  'loop',
  'goals',
];

export function MoreOptions(props: SectionProps & { reloadKey: string }): JSX.Element {
  const [open, setOpen] = useState(false);
  // A problem inside the section would otherwise be invisible while it is closed.
  const failing = HIDDEN_FIELDS.some((k) => props.problems[k] !== undefined);
  const chips = optionChips(props.draft);
  return (
    <details
      className="je-more"
      open={open || failing}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      data-testid="job-more"
    >
      <summary data-testid="job-more-toggle">
        <span className="btn btn-lg">
          More options <ChevronDown size={15} aria-hidden />
        </span>
        {chips.map((chip) => (
          <span key={chip} className="je-chip">
            {chip}
          </span>
        ))}
      </summary>
      <MoreChat {...props} />
      <MoreLimits {...props} />
      <MoreGate {...props} />
    </details>
  );
}
