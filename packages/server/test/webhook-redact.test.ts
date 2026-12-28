import { describe, expect, it } from 'vitest';
import { SURFACE_SCOPES } from '../src/caller/caller.js';
import { lastShownTo } from '../src/jobs/outside-access.js';
import { MASK } from '../src/jobs/webhook/requests.js';
import { surfaceCaller } from './helpers/permissions-rig.js';

const address = { id: 'a_1', secret: 's3cret', handshake: undefined } as never;
const signature = { received: 'bad', expected: 'good', signedText: 'x' };
// As a server from before this wrote it: unmasked.
const old = {
  rejected: {
    at: 1,
    rejected: { code: 'signature-mismatch' },
    method: 'POST',
    headers: { 'x-echo': 's3cret' },
    body: '{"token":"s3cret"}',
    signature,
  },
} as never;

describe('a kept request, as each caller sees it', () => {
  it('masks an old entry and drops its signature for a terminal', () => {
    const seen = JSON.stringify(
      lastShownTo(old, address, surfaceCaller({ surfaceKind: 'terminal' })),
    );
    expect(seen).not.toContain('s3cret');
    expect(seen).not.toContain('good');
    expect(seen).toContain(MASK);
  });

  it('shows a person the signature', () => {
    expect(lastShownTo(old, address, surfaceCaller({ surfaceKind: 'web' }))).toBe(old);
  });
});
