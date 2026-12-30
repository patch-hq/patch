// The real `patch-check` helper, built here and run against this Mac's Secure Enclave. It
// never shows a window: a sign is run with interaction disallowed, which must be refused.
// Needs an unlocked Mac with an enclave; on any other computer there is no helper to test.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runHelper } from './check-mac';

const mac = process.platform === 'darwin';

test(
  'the helper makes a key, reloads it, and refuses to sign without a person',
  { skip: !mac },
  async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { buildHelper } = require('../scripts/build-native.cjs') as {
      buildHelper(name: string, o: { outDir: string }): string;
    };
    const run = runHelper(
      buildHelper('patch-check', { outDir: mkdtempSync(join(tmpdir(), 'check-helper-')) }),
    );

    assert.deepEqual(await run('status'), { status: 'ready' }, 'unlock this Mac and try again');

    const made = await run('enroll');
    assert.match(made.blob ?? '', /^[A-Za-z0-9+/]+=*$/);
    const point = Buffer.from(made.publicKey ?? '', 'base64url');
    assert.equal(point.length, 65);
    assert.equal(point[0], 0x04);

    const refused = await run('sign', {
      blob: made.blob!,
      message: 'patch-check 1\nx',
      what: 'Test',
      interactive: false,
    });
    assert.equal(refused.signature, undefined);
    assert.match(refused.error ?? '', /could not sign: .*interaction/i);

    const bad = await run('sign', { blob: 'AAAA', message: 'm', what: 'Test', interactive: false });
    assert.match(bad.error ?? '', /could not be opened/);

    const empty = await run('sign', { blob: '', message: 'm', what: 'Test', interactive: false });
    assert.match(empty.error ?? '', /not a key/);
  },
);
