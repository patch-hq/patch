import { describe, expect, it } from 'vitest';
import type { ChatInputEvent, ChatSpawnRequestEvent, JobSource } from '@patch/wire';
import { forHostProtocol } from '../src/legacy-job-source.js';

const event = { payload: { subject: 'Hi' }, webhook: { id: 'a', name: 'Phone' } };
const source: JobSource = {
  kind: 'job',
  jobId: 'j',
  name: 'Delivery updates',
  autonomy: 'Work alone.',
  event,
};
const input = (message: string, s: JobSource = source): ChatInputEvent => ({
  type: 'chat.input',
  chatId: 'c',
  localId: 'l',
  message,
  source: s,
});
const spawn = (prompt: string): ChatSpawnRequestEvent => ({
  type: 'chat.spawn_request',
  hostId: 'h',
  folder: '/x',
  prompt,
  source,
});
const request = `Trigger event:\n\`\`\`json\n${JSON.stringify(event, null, 2)}\n\`\`\``;

describe('a job fire sent to a host below the typed protocol', () => {
  it('goes unchanged to a host that reads the typed fields', () => {
    expect(forHostProtocol(input('go'), 14)).toEqual(input('go'));
  });

  it('carries the whole text in the message and names the sender in the key the host draws from', () => {
    expect(forHostProtocol(input('go'), 13)).toEqual({
      ...input('go', {
        kind: 'job',
        jobId: 'j',
        webhook: { sender: 'Phone', line: 'Delivery updates' },
      }),
      message: `Work alone.\n\ngo\n\n${request}`,
    });
  });

  it('keeps a leading command first, with the autonomy prompt after it', () => {
    expect(forHostProtocol(input('/triage\n\ngo'), 13)).toMatchObject({
      message: `/triage\n\nWork alone.\n\ngo\n\n${request}`,
    });
  });

  it('sends a spawn its whole prompt and no source', () => {
    const sent = forHostProtocol(spawn('go'), 13) as ChatSpawnRequestEvent;
    expect(sent.prompt).toBe(`Work alone.\n\ngo\n\n${request}`);
    expect(sent).not.toHaveProperty('source');
  });

  it('is the same sent twice', () => {
    const once = forHostProtocol(input('go'), 13);
    expect(forHostProtocol(once, 13)).toEqual(once);
  });

  it('leaves what is not a job fire alone', () => {
    const plain: ChatInputEvent = { type: 'chat.input', chatId: 'c', localId: 'l', message: 'hi' };
    expect(forHostProtocol(plain, 13)).toBe(plain);
  });
});
