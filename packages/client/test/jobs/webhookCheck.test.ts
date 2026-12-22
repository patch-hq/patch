import { describe, expect, it } from 'vitest';
import { webhookPreset } from '@patch/wire/jobs';
import {
  checkedWords,
  presetOf,
  type AddressSettings,
  senderOf,
  userChoosesSecret,
  withCheckType,
  withSecret,
  withSender,
} from '../../src/jobs/webhookCheck.js';

const none: AddressSettings = { name: 'A', check: { type: 'none' } };

describe('choosing a sender', () => {
  it('sets the sender’s check and handshake and keeps the secret', () => {
    const t = withSender({ ...none, secret: 's' }, 'slack');
    expect(t).toEqual({
      name: 'A',
      check: webhookPreset('slack')!.check,
      handshake: webhookPreset('slack')!.handshake,
      preset: 'slack',
      secret: 's',
    });
    expect(senderOf(t)).toBe('slack');
  });

  it('moving to another sender drops the first one’s handshake; any service drops the sender', () => {
    const t = withSender(withSender(none, 'slack'), 'github');
    expect(t).not.toHaveProperty('handshake');
    expect(senderOf(withSender(t, ''))).toBe('');
  });

  it('offers Generate only where the user picks the secret', () => {
    expect(userChoosesSecret(withSender(none, 'github'))).toBe(true);
    expect(userChoosesSecret(withSender(none, 'telegram'))).toBe(true);
    expect(userChoosesSecret(none)).toBe(true);
    for (const id of ['stripe', 'todoist', 'slack', 'svix', 'notion', 'linear']) {
      expect(userChoosesSecret(withSender(none, id)), id).toBe(false);
    }
  });
});

describe('the kind of check', () => {
  it('a hand-picked kind leaves the sender, keeps the secret, and None drops it', () => {
    const t = withSender({ ...none, secret: 's' }, 'github');
    const token = withCheckType(t, 'token');
    expect(token).toMatchObject({ check: { type: 'token' }, secret: 's' });
    expect(presetOf(token)).toBeUndefined();
    expect(withCheckType(token, 'none')).not.toHaveProperty('secret');
  });

  it('an emptied secret is absent, not blank', () => {
    expect(withSecret({ ...none, secret: 's' }, '')).not.toHaveProperty('secret');
  });
});

describe('the one-line summary of how an address is checked', () => {
  it('says what is checked in words', () => {
    expect(checkedWords({ type: 'none' })).toBe('not checked');
    expect(checkedWords(webhookPreset('todoist')!.check)).toBe('signature checked');
    expect(checkedWords(webhookPreset('github')!.check)).toBe('signature checked');
    expect(checkedWords(webhookPreset('telegram')!.check)).toBe('token checked');
  });
});
