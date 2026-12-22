import { describe, it, expect } from 'vitest';
import { isRelayablePath } from '../src/api-rpc-bridge.js';

describe('the host-link bridge and the Manager tools', () => {
  it('relays the Manager row and its switch, and no other chat’s', () => {
    expect(isRelayablePath('/api/chats/thread_manager')).toBe(true);
    expect(isRelayablePath('/api/chats/thread_manager/disable')).toBe(true);
    expect(isRelayablePath('/api/chats/abc/disable')).toBe(false);
    expect(isRelayablePath('/api/chats/abc')).toBe(false);
  });
});
