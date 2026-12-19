import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useChatStore } from '../stores/chatStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { pushVoiceError } from '../lib/voiceErrors.js';

const latest = () => useUiStore.getState().errors.at(-1)!;

beforeEach(() => {
  useUiStore.setState({ errors: [] });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('pushVoiceError', () => {
  it('toasts the table sentence, and puts the raw code and message on the console', () => {
    pushVoiceError({ code: 'auth_failed', message: 'voice token: signature mismatch' });
    expect(latest().message).toBe('Voice couldn’t start');
    expect(latest().detail).toBe('Try again. If it keeps happening, report it.');
    expect(console.error).toHaveBeenCalledWith(
      '[patch-voice] auth_failed: voice token: signature mismatch',
    );
  });

  it('names the chat’s host in the sentence', () => {
    useChatStore.setState({ chats: { c1: { chatId: 'c1', hostId: 'h1' } } as never });
    usePresenceStore.setState({
      hosts: { h1: { hostId: 'h1', host: { hostName: 'Work mac' } } } as never,
    });
    pushVoiceError({ code: 'host_unreachable', message: 'gone' }, { chatId: 'c1' });
    expect(latest().detail).toBe('Work mac is offline. The call picks up when it’s back.');
  });

  it('offers Retry only when the caller can re-run it', () => {
    pushVoiceError({ code: 'token_expired', message: 'x' });
    expect(latest().retry).toBeNull();
    useUiStore.setState({ errors: [] });
    pushVoiceError({ code: 'token_expired', message: 'y' }, { retry: () => undefined });
    expect(latest().retry).not.toBeNull();
  });
});
