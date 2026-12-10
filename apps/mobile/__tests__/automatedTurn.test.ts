import { describe, expect, it } from 'vitest';
import { automatedTurnSummary } from '../src/components/chat/timeline/SystemRows';
import type { ChatEventEntry } from '../src/stores/chatStore';

const entry = (over: Partial<ChatEventEntry>): ChatEventEntry =>
  ({ seq: 1, kind: 'message', role: 'user', at: 0, ...over }) as ChatEventEntry;

describe('automatedTurnSummary', () => {
  it('labels a watch update instead of showing it as typed', () => {
    expect(
      automatedTurnSummary(entry({ origin: 'machine', content: '[watch] "build" exited 0' })),
    ).toBe('Watch update — "build" exited 0');
  });
  it('names the blocking hook', () => {
    expect(
      automatedTurnSummary(
        entry({ hookTrigger: { hooks: [{ hookId: 'h', hookName: 'lint' }] }, content: 'x' }),
      ),
    ).toBe('Hook blocked — lint');
  });
  it('labels a job fire', () => {
    expect(automatedTurnSummary(entry({ jobTrigger: true, content: 'run report' }))).toBe(
      'Job fired — run report',
    );
  });
});
