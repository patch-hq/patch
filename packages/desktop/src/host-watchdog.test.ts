import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { watchHost } from './host-watchdog';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('watchHost', () => {
  it('reports only changes in whether the host answers, and restarts nothing', async () => {
    const replies = [true, true, false, false, true];
    const seen: boolean[] = [];
    const stop = watchHost({
      answers: async () => replies.shift() ?? true,
      onChange: (r) => seen.push(r),
      onError: () => assert.fail('no error expected'),
      intervalMs: 5,
    });
    await sleep(100);
    stop();
    assert.deepEqual(seen, [true, false, true]);
  });
  it('says so when it cannot judge, rather than calling the host healthy', async () => {
    const errors: string[] = [];
    const seen: boolean[] = [];
    const stop = watchHost({
      answers: async () => {
        throw new Error('no key file');
      },
      onChange: (r) => seen.push(r),
      onError: (e) => errors.push(e.message),
      intervalMs: 5,
    });
    await sleep(30);
    stop();
    assert.deepEqual(seen, []);
    assert.equal(errors[0], 'no key file');
  });
});
