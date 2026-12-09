import { describe, expect, it } from 'vitest';
import { APP_CSP, cspHeader } from '@patch/wire/app-csp';
import { workerFileNames } from '../../worker-policy';

describe('worker file names', () => {
  it('change when the app policy changes', () => {
    const now = cspHeader(APP_CSP);
    expect(workerFileNames(now)).toBe(workerFileNames());
    expect(workerFileNames(`${now};worker-src 'none'`)).not.toBe(workerFileNames(now));
  });
});
