// A loaded-but-blank window is reloaded quietly first, then named, never left white.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BLANK_PAGE_RETRY_MS,
  BLANK_RETRY_BACKOFF_MS,
  MOUNT_PROBE,
  blankRetryDelay,
  blankWindowPage,
  isBlankWindowPage,
} from './blank-window';

test('the probe looks at the SPA root', () => {
  assert.match(MOUNT_PROBE, /getElementById\('root'\)/);
});

test('a blank window gets quiet reloads before the error page', () => {
  assert.equal(blankRetryDelay(0), null);
  BLANK_RETRY_BACKOFF_MS.forEach((ms, i) => assert.equal(blankRetryDelay(i + 1), ms));
  assert.equal(blankRetryDelay(BLANK_RETRY_BACKOFF_MS.length + 1), null);
});

test('the error page is recognised so it is not probed as the app', () => {
  assert.ok(isBlankWindowPage('data:text/html;charset=utf-8,x'));
  assert.ok(!isBlankWindowPage('https://x.test/app/'));
});

test('the page names the version and host, links back, escaped', () => {
  const html = blankWindowPage({ url: 'https://x.test/app/?a="<b>"', shellVersion: '1.1.1672' });
  assert.ok(html.includes('1.1.1672'));
  assert.ok(html.includes('x.test'));
  assert.ok(html.includes('Patch couldn’t load'));
  assert.ok(!html.includes('<b>'));
  assert.ok(!html.includes('different versions'));
});

test('the page retries by itself, on a timer and when the network returns', () => {
  const html = blankWindowPage({ url: 'https://x.test/app/', shellVersion: '1' });
  assert.ok(html.includes(`},${BLANK_PAGE_RETRY_MS});`));
  assert.ok(html.includes("addEventListener('online'"));
  assert.ok(html.includes('"https://x.test/app/"'));
});

test('a url cannot close the inline script', () => {
  const html = blankWindowPage({
    url: 'https://x.test/</script><script>alert(1)',
    shellVersion: '1',
  });
  assert.ok(!html.includes('</script><script>alert(1)'));
});
