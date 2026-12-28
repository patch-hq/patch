// spec/02 § Permission mode — a mode is named by what it does, in words that
// belong to no one provider (the table lives in @patch/wire).

import { describe, it, expect } from 'vitest';
import { permissionModeLabel } from '../src/index.js';

describe('permissionModeLabel', () => {
  it('humanises an unknown mode rather than hiding it', () => {
    expect(permissionModeLabel('somethingNewEntirely')).toBe('Something new entirely');
  });
});
