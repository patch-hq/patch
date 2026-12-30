import { describe, expect, it } from 'vitest';
import { fileErrorText, newFileErrorText } from '../../src/files/errorText.js';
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

describe('newFileErrorText', () => {
  it('says why a file could not be made, and anything else as fileErrorText does', () => {
    const refused = (code: string) => new ApiError(400, `${code}: /p/a.md`, { error: code });
    expect(newFileErrorText(refused('exists'), 'a.md')).toBe('a.md already exists');
    expect(newFileErrorText(refused('not_found'), 'a.md')).toBe('This folder is no longer there');
    expect(newFileErrorText(refused('permission_denied'), 'a.md')).toBe(
      'No permission for this folder',
    );
    expect(newFileErrorText(refused('host_offline'), 'a.md')).toBe('Host offline');
  });
});
