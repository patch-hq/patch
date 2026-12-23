import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as Linking from 'expo-linking';
import { redirectSystemPath } from '../app/+native-intent';
import { carryOut } from '../src/lib/openLink';

vi.mock('../src/lib/openLink', () => ({ carryOut: vi.fn() }));

describe('redirectSystemPath', () => {
  beforeEach(() => vi.mocked(carryOut).mockClear());

  it('opens the start, with nothing to say, when the app is opened by its icon', () => {
    expect(redirectSystemPath({ path: Linking.createURL('/'), initial: true })).toBe('/');
    expect(carryOut).not.toHaveBeenCalled();
  });

  it('still says why a link that names no screen went nowhere', () => {
    expect(redirectSystemPath({ path: 'patch://nowhere', initial: true })).toBe('/');
    expect(carryOut).toHaveBeenCalledWith(expect.objectContaining({ kind: 'refused' }));
  });
});
