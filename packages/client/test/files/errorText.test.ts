import { describe, expect, it } from 'vitest';
import { fileErrorText } from '../../src/files/errorText.js';
import { ApiError } from '../../src/rest/request.js';

describe('fileErrorText', () => {
  it('says a known code as a sentence, and anything else as it came', () => {
    expect(fileErrorText(new ApiError(404, 'not_found: x', { error: 'not_found' }))).toBe(
      'This file is no longer there',
    );
    expect(fileErrorText(new ApiError(500, 'internal: x', { error: 'internal' }))).toBe(
      'internal: x',
    );
    expect(fileErrorText(new Error('boom'))).toBe('boom');
    expect(fileErrorText('plain')).toBe('plain');
  });
});
