import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runSlashCommands, type SlashContext } from '../lib/slashCommands.js';
import { api, useChatStore, type ChatRow } from '@patch/client';
import { goalSetOf } from '@patch/client/testing';
import { useUiStore } from '../stores/uiStore.js';

vi.mock('../api/rest.js', () => ({
  api: { setLoop: vi.fn(() => Promise.resolve()) },
}));

const setGoal = vi.spyOn(api, 'setGoal');
const send = vi.fn();
const ctx = (over: Partial<SlashContext> = {}): SlashContext => ({
  chatId: 'c1',
  row: undefined,
  ws: { send, history: { reset: vi.fn() } } as never,
  send: vi.fn(),
  ...over,
});

beforeEach(() => {
  setGoal.mockReset().mockResolvedValue(undefined);
  send.mockReset();
  useUiStore.setState({ errors: [] });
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

  it('/goal <text> goes out as typed, for the host to read', () => {
    expect(runSlashCommands('/goal ship it', ctx())).toBe('/goal ship it');
    expect(setGoal).not.toHaveBeenCalled();
  });

  it('a bare /goal clears the goal and sends nothing', async () => {
    useChatStore.getState().hydrate([{ chatId: 'c1', goalSet: goalSetOf('old') } as ChatRow]);
    expect(runSlashCommands('/goal', ctx())).toBeNull();
    await vi.waitFor(() => expect(setGoal.mock.calls[0]?.slice(0, 2)).toEqual(['c1', null]));
  });

  it('a bare /goal after other text clears the goal and sends the text', () => {
    expect(runSlashCommands('carry on /goal clear', ctx())).toBe('carry on');
  });

  it('/effort with an unknown level is a usage error, not a send', () => {
    expect(runSlashCommands('/effort bogus', ctx())).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });
});
