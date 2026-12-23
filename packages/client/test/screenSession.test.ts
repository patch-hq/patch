import { describe, expect, it, vi } from 'vitest';
import { stateRowFields, newRow, mergeRow } from '../src/chat/rows.js';
import { sendScreenDrive } from '../src/screen/drive.js';

const session = { driver: 'agent' as const, since: 1, action: 'Clicking' };

describe('screen session on a chat row', () => {
  it('chat.state: omitted keeps it, null clears it', () => {
    const row = mergeRow(newRow('c1', 'h1', ''), stateRowFields({ screen: session }));
    expect(row.screen).toEqual(session);
    expect(mergeRow(row, stateRowFields({})).screen).toEqual(session);
    expect(mergeRow(row, stateRowFields({ screen: null })).screen).toBeNull();
  });

  it('sends the drive event', () => {
    const send = vi.fn();
    sendScreenDrive(send, 'c1', 'stop');
    expect(send).toHaveBeenCalledWith({
      type: 'patch.screen_control.drive',
      chatId: 'c1',
      action: 'stop',
    });
  });
});
