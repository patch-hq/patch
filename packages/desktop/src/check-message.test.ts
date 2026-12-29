import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkMessage, checkTitle } from './check-message';

const real =
  'patch-check 1\naccount a1\ndevice d1\nchallenge c1 n1\nexpires 1700000000000\nfor answer\nsubject ' +
  'a'.repeat(64);

test('a check message the server makes passes unchanged', () => {
  assert.equal(checkMessage(real), real);
});

test('anything else is refused, so the key cannot sign other data', () => {
  for (const other of [
    undefined,
    null,
    42,
    {},
    '',
    'patch-check 1',
    'patch-check 2\nx',
    ' patch-check 1\nx',
    'patch-renew\ntoken\n1700000000',
    'patch-connection\ntoken\nchallenge',
    `${real}\0`,
    `${real}\n${'x'.repeat(2048)}`,
  ]) {
    assert.throws(() => checkMessage(other), /check/i, String(other));
  }
});

test('the size limit is in bytes of UTF-8', () => {
  const edge = `patch-check 1\n${'é'.repeat(1017)}`;
  assert.equal(Buffer.byteLength(edge), 2048);
  assert.equal(checkMessage(edge), edge);
  assert.throws(() => checkMessage(`${edge}é`));
});

test('the title is one short line of text', () => {
  assert.equal(checkTitle('  Approve “Run npm test”  '), 'Approve “Run npm test”');
  assert.equal(checkTitle('one\ntwo\r\n\tthree'), 'one two three');
  assert.equal(checkTitle('a\u202eb\u2028c\u2066d'), 'a b c d');
  assert.equal(Array.from(checkTitle('x'.repeat(500))).length, 100);
  assert.equal(Array.from(checkTitle('😀'.repeat(150))).length, 100);
  for (const none of [undefined, null, 5, '', '   ', '\n\t']) {
    assert.throws(() => checkTitle(none), /title/);
  }
});
