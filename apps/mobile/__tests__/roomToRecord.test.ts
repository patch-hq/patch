// A recording is not started with less than 50 MB free (spec/07 § Nothing said is lost).

import { describe, expect, it, vi } from 'vitest';
import { __setFreeBytes } from './stubs/expo-file-system';

vi.unmock('../src/lib/recordings');

import { MIN_FREE_BYTES, roomToRecord } from '../src/lib/recordings';

describe('room to record', () => {
  it('is false under the minimum and true at it', async () => {
    __setFreeBytes(MIN_FREE_BYTES - 1);
    expect(await roomToRecord()).toBe(false);
    __setFreeBytes(MIN_FREE_BYTES);
    expect(await roomToRecord()).toBe(true);
    __setFreeBytes(10 * 1024 ** 3);
  });
});
