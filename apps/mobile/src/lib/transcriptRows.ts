import type { TrackNav } from '@patch/wire';
import type { AttemptPager, EntryRow, Placed, Row } from '@patch/wire/rows';
import type { ChatEventEntry } from '../stores/chatStore';

export type PlacedEntry = Placed<ChatEventEntry>;

/** spec/04 § Forking — whether an edit or a side thread at an entry would fork. */
export type BranchPoint = { edit: boolean; side: boolean };

/** What the transcript list draws: wire's rows, with the fork points, track switcher and attempt pager this surface knows on message rows. */
export type TimelineRow =
  | (EntryRow<PlacedEntry> & { branchPoint?: BranchPoint; pager?: AttemptPager; tracks?: TrackNav })
  | Exclude<Row<PlacedEntry>, { kind: 'entry' }>;

/** The first message seq a row stands for, or `null` for a row that is not a message. */
export function rowFirstSeq(row: TimelineRow): number | null {
  switch (row.kind) {
    case 'entry':
      return row.notes?.[0]?.seq ?? row.entry.seq;
    case 'lines':
      return row.entries[0]?.seq ?? null;
    case 'tool':
    case 'sentTo':
      return row.call.seq;
    case 'toolRun':
      return row.calls[0]?.call.seq ?? null;
    default:
      return null;
  }
}
