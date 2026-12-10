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
  send: vi.fn(),
  ...over,
});

beforeEach(() => {
  setGoal.mockReset().mockResolvedValue(undefined);
  send.mockReset();
  useUiStore.setState({ errors: [], goalEditor: null } as never);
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

  it('/goal <text> opens the editor on the text and sends nothing yet', () => {
    expect(runSlashCommands('/goal ship it', ctx())).toBeNull();
    expect(useUiStore.getState().goalEditor).toMatchObject({ chatId: 'c1', text: 'ship it' });
    expect(setGoal).not.toHaveBeenCalled();
  });

  it('confirming the editor sends the text as the turn', () => {
    const sendTurn = vi.fn();
    runSlashCommands('/goal ship it', ctx({ send: sendTurn }));
    useUiStore.getState().goalEditor!.onConfirmed!();
    expect(sendTurn).toHaveBeenCalledWith('ship it');
  });

  it('text before /goal goes out with the goal text as the turn', () => {
    const sendTurn = vi.fn();
    runSlashCommands('please /goal ship it', ctx({ send: sendTurn }));
    useUiStore.getState().goalEditor!.onConfirmed!();
    expect(sendTurn).toHaveBeenCalledWith('please ship it');
  });

  it('a bare /goal clears the goal and sends nothing', () => {
    expect(runSlashCommands('/goal', ctx())).toBeNull();
    expect(setGoal).toHaveBeenCalledWith('c1', null);
    expect(useUiStore.getState().goalEditor).toBeNull();
  });

  it('/effort with an unknown level is a usage error, not a send', () => {
    expect(runSlashCommands('/effort bogus', ctx())).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });
});
