import { describe, expect, it } from 'vitest';
import type { WebhookAddressView } from '@patch/wire/jobs';
import {
  BEARER_CHECK,
  groupState,
  needsSecret,
  oneLine,
  prettyBody,
  senderCreate,
  senderLabel,
  senderOf,
  senderOptions,
  senderPatch,
  startOfToday,
  targetWords,
} from '../model.js';

const address = (over: Partial<WebhookAddressView> = {}): WebhookAddressView => ({
  id: 'a_1',
  name: 'Phone',
  check: BEARER_CHECK,
  createdAt: 1,
  updatedAt: 1,
  jobCount: 0,
  ...over,
});

describe('the Sender dropdown', () => {
  it('leads with Bearer token, lists the presets, and ends with None and Other', () => {
    const labels = senderOptions().map((o) => o.label);
    expect(labels[0]).toBe('Bearer token');
    expect(labels.slice(-2)).toEqual(['None', 'Other']);
    expect(labels).toContain('GitHub');
    expect(labels).toContain('Stripe');
  });

  it('reads a sender back from an address: preset, bearer, none or other', () => {
    expect(senderOf(address({ preset: 'github' }))).toBe('github');
    expect(senderOf(address())).toBe('bearer');
    expect(senderOf(address({ check: { type: 'none' } }))).toBe('none');
    expect(
      senderOf(
        address({ check: { type: 'token', from: { in: 'header', name: 'x-webhook-secret' } } }),
      ),
    ).toBe('other');
    expect(senderLabel(address({ preset: 'github' }))).toBe('GitHub');
  });

  it('writes a preset with its check and handshake, and the others with none of a preset', () => {
    expect(senderPatch('bearer')).toEqual({ check: BEARER_CHECK, preset: null, handshake: null });
    expect(senderPatch('none')).toMatchObject({ check: { type: 'none' }, preset: null });
    expect(senderPatch('github')).toMatchObject({ preset: 'github', check: { type: 'signature' } });
    expect(() => senderPatch('nope')).toThrow('unknown sender');
  });

  it('creates an address as the sender the way the server expects it', () => {
    expect(senderCreate('Phone', 'bearer')).toEqual({ name: 'Phone', bearer: true });
    expect(senderCreate('Phone', 'none')).toEqual({ name: 'Phone', check: { type: 'none' } });
    expect(senderCreate('Phone', 'stripe')).toEqual({ name: 'Phone', preset: 'stripe' });
  });

  it('asks for a new secret only when the sender needs one and the address has none', () => {
    expect(needsSecret('bearer', {})).toBe(true);
    expect(needsSecret('bearer', { secret: 's' })).toBe(false);
    expect(needsSecret('none', {})).toBe(false);
  });
});

describe('request lines', () => {
  it('puts a body on one line', () => {
    expect(oneLine('{\n  "a": 1,\n  "b": 2\n}')).toBe('{ "a": 1, "b": 2 }');
  });
  it('pretty-prints JSON and leaves anything else as it came', () => {
    expect(prettyBody('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(prettyBody('a=1&b=2')).toBe('a=1&b=2');
  });
  it('counts today from midnight', () => {
    const noon = new Date(2026, 11, 12, 12, 30).getTime();
    expect(new Date(startOfToday(noon)).getHours()).toBe(0);
    expect(noon - startOfToday(noon)).toBe(12.5 * 3_600_000);
  });
});

describe('groups against ticked webhooks', () => {
  const g = { addresses: ['a', 'b'] };
  it('is on when every ticked one is in, some when a few are, off when none', () => {
    expect(groupState(g, ['a', 'b'])).toBe('on');
    expect(groupState(g, ['a', 'c'])).toBe('some');
    expect(groupState(g, ['c'])).toBe('off');
    expect(groupState(g, [])).toBe('off');
  });
  it('names a target in the chat’s words', () => {
    expect(targetWords('Personal messages', 'group')).toBe('Personal messages webhooks');
    expect(targetWords('Phone', 'webhook')).toBe('Phone webhook');
  });
});
