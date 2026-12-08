import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runSlashCommands, type SlashContext } from '../lib/slashCommands.js';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';

const setGoal = vi.fn();
vi.mock('../api/rest.js', () => ({
  api: { setGoal: (...a: unknown[]) => setGoal(...a), setLoop: vi.fn(() => Promise.resolve()) },
}));

const send = vi.fn();
const ctx = (over: Partial<SlashContext> = {}): SlashContext => ({
  chatId: 'c1',
  row: undefined,
  ws: { send, history: { reset: vi.fn() } } as never,
  navigate: vi.fn(),
  ...over,
});

beforeEach(() => {
  setGoal.mockReset().mockResolvedValue(undefined);
  send.mockReset();
  useUiStore.setState({ errors: [] } as never);
});

describe('runSlashCommands', () => {
  it('lets an ordinary message through untouched', () => {
    expect(runSlashCommands('hello there', ctx())).toBe('hello there');
  });

  it('/clear empties the transcript and sends nothing', () => {
    const clearTimeline = vi.spyOn(useChatStore.getState(), 'clearTimeline');
    expect(runSlashCommands('/clear', ctx())).toBeNull();
    expect(clearTimeline).toHaveBeenCalledWith('c1');
  });

  it('/goal <text> sets the goal and still sends the text as the turn', () => {
    expect(runSlashCommands('/goal ship it', ctx())).toBe('ship it');
    expect(setGoal).toHaveBeenCalledWith('c1', 'ship it');
  });

  it('a bare /goal clears the goal and sends nothing', () => {
    expect(runSlashCommands('/goal', ctx())).toBeNull();
    expect(setGoal).toHaveBeenCalledWith('c1', null);
  });

  it('/effort with an unknown level is a usage error, not a send', () => {
    expect(runSlashCommands('/effort bogus', ctx())).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });
});
