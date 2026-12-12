// Whatever fails, the window shows a diagnostic page with a countdown, never nothing.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ERR_ABORTED,
  MOUNT_PROBE,
  RETRY_LADDER_MS,
  diagnosticPage,
  isDiagnosticPage,
  isServerError,
  plainLine,
  retryDelay,
  shouldRetryLoad,
  type LoadFailure,
} from './load-diagnostic';

const base = { url: 'https://x.test/app/', shellVersion: '1.1.3147', attempt: 2, now: 1_000 };

test('the ladder widens, then holds at its last step for ever', () => {
  RETRY_LADDER_MS.forEach((ms, i) => assert.equal(retryDelay(i + 1), ms));
  assert.equal(retryDelay(RETRY_LADDER_MS.length + 50), RETRY_LADDER_MS.at(-1));
  assert.equal(retryDelay(0), RETRY_LADDER_MS[0]);
});

test('an aborted or subframe load is not a failure', () => {
  assert.equal(shouldRetryLoad(ERR_ABORTED, true), false);
  assert.equal(shouldRetryLoad(-105, false), false);
  assert.equal(shouldRetryLoad(-105, true), true);
});

test('any 4xx/5xx main-frame response is a server error', () => {
  assert.equal(isServerError(200), false);
  assert.equal(isServerError(503), true);
  assert.equal(isServerError(404), true);
});

test('the probe ignores the boot markup', () => {
  assert.match(MOUNT_PROBE, /data-boot/);
});

test('the error page is recognised so it is not probed as the app', () => {
  assert.ok(isDiagnosticPage('data:text/html;charset=utf-8,x'));
  assert.ok(!isDiagnosticPage('https://x.test/app/'));
});

test('every failure has a plain-language line and its detail under a collapsed section', () => {
  const failures: LoadFailure[] = [
    { kind: 'http', status: 503 },
    { kind: 'http', status: 500 },
    { kind: 'load', errorCode: -102, errorDescription: 'ERR_CONNECTION_REFUSED' },
    { kind: 'unmounted' },
    { kind: 'crashed', reason: 'oom' },
  ];
  for (const failure of failures) {
    const html = diagnosticPage({ ...base, failure, retryAt: 6_000 });
    assert.ok(html.includes(plainLine(failure).replace('’', '’')));
    assert.ok(html.includes('<details><summary>Details</summary>'));
    assert.ok(!html.includes('<details open'));
    assert.ok(html.includes('1.1.3147'));
    assert.ok(html.includes('x.test'));
  }
});

test('the page carries the retry time and counts down to it', () => {
  const html = diagnosticPage({ ...base, failure: { kind: 'http', status: 503 }, retryAt: 6_000 });
  assert.ok(html.includes('var retryAt=6000;'));
  assert.ok(html.includes('Trying again in '));
  assert.ok(html.includes('HTTP 503'));
});

test('the url is escaped in the markup and cannot close the inline script', () => {
  const html = diagnosticPage({
    ...base,
    url: 'https://x.test/</script><script>alert(1)"<b>',
    failure: { kind: 'unmounted' },
    retryAt: 2,
  });
  assert.ok(!html.includes('</script><script>alert(1)'));
  assert.ok(!html.includes('<b>'));
});

test("a 500 from the app's own listener says its screens are missing, not that the server is down", () => {
  assert.match(plainLine({ kind: 'http', status: 500 }), /own screens are missing/);
  assert.match(plainLine({ kind: 'http', status: 503 }), /starting up or updating/);
});
