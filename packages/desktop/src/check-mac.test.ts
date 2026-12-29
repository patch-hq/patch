import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { macCheck, readCheckKey, type HelperAnswer, type HelperRun } from './check-mac';

function mac(answers: Record<string, HelperAnswer | (() => HelperAnswer)>) {
  const dir = mkdtempSync(join(tmpdir(), 'check-mac-'));
  const keyFile = join(dir, 'check-key');
  const calls: Array<{ op: string; request?: unknown }> = [];
  const run: HelperRun = async (op, request) => {
    calls.push({ op, request });
    const a = answers[op];
    if (a === undefined) throw new Error(`unexpected ${op}`);
    return typeof a === 'function' ? a() : a;
  };
  return { check: macCheck({ run, keyFile }), keyFile, calls, dir };
}

const SIGNED = { signature: 'sig', publicKey: 'pub' };

test('status says what the helper says, and never signs', async () => {
  for (const [answer, status] of [
    [{ status: 'ready' }, 'ready'],
    [{ locked: true }, 'locked'],
    [{ unsupported: true }, 'unsupported'],
  ] as const) {
    const m = mac({ status: answer as HelperAnswer });
    assert.equal(await m.check.status(), status);
    assert.deepEqual(
      m.calls.map((c) => c.op),
      ['status'],
    );
  }
  await assert.rejects(mac({ status: { error: 'boom' } }).check.status(), /boom/);
  await assert.rejects(mac({ status: {} }).check.status(), /does not know/);
});

test('the first signature makes a key, keeps it owner-only, and signs with it', async () => {
  const m = mac({ enroll: { blob: 'QUJD', publicKey: 'pub' }, sign: SIGNED });
  assert.deepEqual(await m.check.sign('patch-check 1\nx', 'Approve it'), SIGNED);
  assert.deepEqual(
    m.calls.map((c) => c.op),
    ['enroll', 'sign'],
  );
  assert.deepEqual(m.calls[1]!.request, {
    blob: 'QUJD',
    message: 'patch-check 1\nx',
    what: 'Approve it',
  });
  assert.equal(readCheckKey(m.keyFile), 'QUJD');
  assert.equal(statSync(m.keyFile).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(m.dir), ['check-key']);
});

test('a later signature reloads the kept key and makes no new one', async () => {
  const m = mac({ sign: SIGNED });
  writeFileSync(m.keyFile, 'QUJD');
  await m.check.sign('patch-check 1\nx', 't');
  await m.check.sign('patch-check 1\ny', 't');
  assert.deepEqual(
    m.calls.map((c) => c.op),
    ['sign', 'sign'],
  );
});

test('a key file that is not a key is an error, and nothing replaces it', async () => {
  for (const text of ['', 'not base64!', '{"json":1}\n']) {
    const m = mac({ enroll: { blob: 'QUJD', publicKey: 'pub' }, sign: SIGNED });
    writeFileSync(m.keyFile, text);
    await assert.rejects(m.check.sign('patch-check 1\nx', 't'), /not a check key/);
    assert.deepEqual(m.calls, []);
    assert.equal(statSync(m.keyFile).size, text.length);
  }
});

test('a key file that cannot be read is an error, and nothing replaces it', async () => {
  const m = mac({ enroll: { blob: 'QUJD', publicKey: 'pub' }, sign: SIGNED });
  writeFileSync(m.keyFile, 'QUJD');
  chmodSync(m.keyFile, 0o000);
  try {
    if (process.getuid?.() === 0) return;
    await assert.rejects(m.check.sign('patch-check 1\nx', 't'), /could not read its check key/);
    assert.deepEqual(m.calls, []);
  } finally {
    chmodSync(m.keyFile, 0o600);
  }
});

test('a saved key the enclave will not open is the helper’s error, and the file stays', async () => {
  const m = mac({ sign: { error: 'the saved check key could not be opened: corrupted' } });
  writeFileSync(m.keyFile, 'QUJD');
  await assert.rejects(m.check.sign('patch-check 1\nx', 't'), /could not be opened: corrupted/);
  assert.equal(readCheckKey(m.keyFile), 'QUJD');
});

test('closing the window is cancelled; the key stays for next time', async () => {
  const m = mac({ enroll: { blob: 'QUJD', publicKey: 'pub' }, sign: { cancelled: true } });
  assert.equal(await m.check.sign('patch-check 1\nx', 't'), 'cancelled');
  assert.equal(readCheckKey(m.keyFile), 'QUJD');
});

test('everything else is an error in words', async () => {
  const sign = (a: HelperAnswer) => {
    const m = mac({ sign: a });
    writeFileSync(m.keyFile, 'QUJD');
    return m.check.sign('patch-check 1\nx', 't');
  };
  await assert.rejects(sign({ locked: true }), /locked/);
  await assert.rejects(sign({ unsupported: true }), /Secure Enclave/);
  await assert.rejects(
    sign({ error: 'could not sign: User interaction is required.' }),
    /interaction/,
  );
  await assert.rejects(sign({}), /does not know/);
  await assert.rejects(sign({ signature: 'only-half' }), /does not know/);
  const m = mac({ enroll: { locked: true } });
  await assert.rejects(m.check.sign('patch-check 1\nx', 't'), /locked/);
  assert.equal(existsSync(m.keyFile), false);
});

test('a missing key file reads as no key', () => {
  assert.equal(readCheckKey(join(tmpdir(), 'check-mac-nothing-here')), null);
});
