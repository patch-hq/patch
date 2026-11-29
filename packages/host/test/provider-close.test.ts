import { describe, expect, test } from 'vitest';
import { isRecoverableClose } from '../src/audio/providerClose.js';

describe('isRecoverableClose', () => {
  test('an idle close and a dropped transport are recoverable', () => {
    expect(
      isRecoverableClose({ wsCode: 1008, text: 'Session closed due to client inactivity.' }),
    ).toBe(true);
    for (const wsCode of [1001, 1006, 1011, 1012, 1013]) {
      expect(isRecoverableClose({ wsCode })).toBe(true);
    }
  });

  test('a refusal is not', () => {
    expect(isRecoverableClose({ wsCode: 1008, text: 'API key not valid' })).toBe(false);
    expect(isRecoverableClose({ wsCode: 1003 })).toBe(false);
    expect(isRecoverableClose({ wsCode: 3000 })).toBe(false);
    expect(isRecoverableClose({})).toBe(false);
  });
});
