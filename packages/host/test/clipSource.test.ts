import { describe, expect, it } from 'vitest';
import { ClipSourceError, loadClip } from '../src/audio/clipSource.js';

describe('loadClip', () => {
  it('refuses a relative path', async () => {
    await expect(loadClip('sounds/step.wav')).rejects.toThrow(ClipSourceError);
  });

  it('refuses a file that is not there', async () => {
    await expect(loadClip('/nonexistent/step.wav')).rejects.toThrow('no file at');
  });
});
