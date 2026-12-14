import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { SnoozeRecord } from '@patch/wire';
import type { SnoozeRow } from '@patch/wire/rows';
import { SnoozeDivider } from '../components/SnoozeDivider.js';

const rec = (outcome: SnoozeRecord['outcome']): SnoozeRecord => ({
  setId: 's',
  startedAt: 1_700_000_000_000,
  startSeq: 1,
  until: 1_700_003_600_000,
  endedAt: 1_700_003_600_000,
  outcome,
  backCleared: false,
});

const row = (outcome: SnoozeRecord['outcome'], part: SnoozeRow['part'] = 'return'): SnoozeRow => ({
  kind: 'snooze',
  key: `snooze-${part}`,
  rank: 1,
  record: rec(outcome),
  part,
  text: 'Returned from snooze',
});

describe('SnoozeDivider error details', () => {
  it('shows the error message after tapping Details', () => {
    render(
      <SnoozeDivider
        row={row({
          kind: 'errored',
          at: 1_700_000_100_000,
          error: { code: 'x', message: 'boom' },
        })}
      />,
    );
    expect(screen.queryByTestId('snooze-error-detail')).toBeNull();
    fireEvent.click(screen.getByTestId('snooze-error-toggle'));
    expect(screen.getByTestId('snooze-error-detail').textContent).toContain('boom');
  });
  it('has no Details control without an error', () => {
    render(<SnoozeDivider row={row({ kind: 'finished', at: 1_700_000_100_000 })} />);
    expect(screen.queryByTestId('snooze-error-toggle')).toBeNull();
  });
  it('keeps the error on the return line, not the start line', () => {
    render(
      <SnoozeDivider
        row={row({ kind: 'errored', at: 1, error: { code: 'x', message: 'boom' } }, 'start')}
      />,
    );
    expect(screen.queryByTestId('snooze-error-toggle')).toBeNull();
  });
});
