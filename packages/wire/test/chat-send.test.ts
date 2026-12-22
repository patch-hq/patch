import { describe, it, expect } from 'vitest';
import { parseChatSend, parseAgentReturn, sendToCall, isGroupableToolCall } from '../src/index.js';

// The tag is read on old records only (rows/lineOf `sentFrom`); nothing writes it.
describe('the tag on a message recorded before `from`', () => {
  it('reads the sender and a multi-line message', () => {
    expect(parseChatSend('[from Release notes; chat chat-42] line one\n\nline two')).toEqual({
      chatId: 'chat-42',
      title: 'Release notes',
      message: 'line one\n\nline two',
    });
    expect(parseChatSend('[from chat c1] hi')).toEqual({
      chatId: 'c1',
      title: null,
      message: 'hi',
    });
  });

  it('leaves ordinary text and agent returns alone', () => {
    expect(parseChatSend('hello')).toBeNull();
    expect(parseChatSend('[from the user] hello')).toBeNull();
    expect(parseChatSend('[from Folk; agent abc] reply')).toBeNull();
    expect(parseAgentReturn('[from Folk; chat c1] x')).toBeNull();
  });
});

describe('sendToCall', () => {
  it('reads the target and message of a patch_send_to call', () => {
    expect(sendToCall('mcp__patch__patch_send_to', { chatId: 'c9', message: 'go' })).toEqual({
      chatId: 'c9',
      message: 'go',
    });
    expect(sendToCall('patch_send_to', { chatId: 'c9', message: 'go' })).not.toBeNull();
  });

  it('refuses other tools and malformed args', () => {
    expect(sendToCall('Bash', { chatId: 'c9', message: 'go' })).toBeNull();
    expect(sendToCall('patch_send_to', { chatId: 'c9' })).toBeNull();
    expect(sendToCall('patch_send_to', { message: 'go' })).toBeNull();
  });

  it('keeps a send out of collapsed tool runs', () => {
    expect(isGroupableToolCall('mcp__patch__patch_send_to', { chatId: 'c', message: 'm' })).toBe(
      false,
    );
    expect(isGroupableToolCall('mcp__patch__patch_send_to', {})).toBe(true);
  });
});

describe('call replies', () => {
  it('round-trips a reply with the chat it came from', async () => {
    const { formatCallReply, parseCallReply } = await import('../src/chat-send.js');
    const line = formatCallReply('c-1', 'Angle grinder [safety]', { text: '**Wear** goggles.' });
    expect(parseCallReply(line)).toEqual({
      chatId: 'c-1',
      title: 'Angle grinder [safety',
      text: '**Wear** goggles.',
      failed: false,
    });
  });
  it('round-trips a failure', async () => {
    const { formatCallReply, parseCallReply } = await import('../src/chat-send.js');
    const line = formatCallReply('c-1', 'Garden', { error: 'turn failed' });
    expect(parseCallReply(line)).toMatchObject({
      chatId: 'c-1',
      failed: true,
      text: 'turn failed',
    });
  });
});
