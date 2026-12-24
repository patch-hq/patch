import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { endRejectedSession, rejectedReason, clearRejectedReason } from '../lib/rejectedSession.js';
import { loadCredential, saveCredential } from '../lib/credential.js';

const jwt = `h.${btoa(JSON.stringify({ surface_id: 's' }))}.sig`;

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe('a refused credential ends the session cleanly', () => {
  it('forgets the credential and the copies of the server, remembers why, and only then reloads', async () => {
    saveCredential(jwt);
    window.localStorage.setItem('patch.feedPos', '41');
    const order: string[] = [];
    const reload = vi.fn(() => {
      order.push(
        `reload with credential ${loadCredential()} and feed ${window.localStorage.getItem('patch.feedPos')}`,
      );
    });
    await endRejectedSession('unauthenticated', reload);
    expect(reload).toHaveBeenCalledOnce();
    expect(order).toEqual(['reload with credential null and feed null']);
    expect(rejectedReason()).toBe('unauthenticated');
  });

  it('keeps the reason through the reload until the person signs in again', async () => {
    await endRejectedSession('revoked', () => undefined);
    expect(rejectedReason()).toBe('revoked');
    clearRejectedReason();
    expect(rejectedReason()).toBeNull();
  });
});
