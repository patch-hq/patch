import { describe, expect, it } from 'vitest';
import { detectSaveConflict, platformLabel, archLabel } from '../src/index.js';

describe('detectSaveConflict', () => {
  it('is not a conflict when the disk is where the draft started', () => {
    expect(detectSaveConflict({ baseline: 'a', onDisk: 'a', draft: 'b' })).toBe(false);
  });
  it('is not a conflict when the disk already holds the draft', () => {
    expect(detectSaveConflict({ baseline: 'a', onDisk: 'b', draft: 'b' })).toBe(false);
  });
  it('is a conflict when someone else moved the disk elsewhere', () => {
    expect(detectSaveConflict({ baseline: 'a', onDisk: 'c', draft: 'b' })).toBe(true);
  });
});

describe('host labels', () => {
  it('names a platform and architecture, and passes unknown ones through', () => {
    expect(platformLabel('darwin')).toBe('macOS');
    expect(platformLabel('freebsd')).toBe('freebsd');
    expect(archLabel('darwin', 'arm64')).toBe('Apple Silicon');
    expect(archLabel('linux', 'x64')).toBe('x64');
  });
});
