import { describe, it, expect } from 'vitest';
import { fileStatus, type StatusInput } from '../src/lib/fileStatus';

const quiet: StatusInput = {
  error: null,
  saveError: null,
  conflict: false,
  saving: false,
  dirty: false,
  agent: null,
};

describe('fileStatus', () => {
  it('says Saved when nothing is pending', () => {
    expect(fileStatus(quiet)).toEqual({ text: 'Saved', problem: false, live: false });
  });
  it('says what is pending', () => {
    expect(fileStatus({ ...quiet, dirty: true }).text).toBe('Unsaved');
    expect(fileStatus({ ...quiet, dirty: true, saving: true }).text).toBe('Saving…');
  });
  it('names the agent editing, with the live mark', () => {
    expect(fileStatus({ ...quiet, agent: 'bus-watch' })).toEqual({
      text: 'bus-watch is editing this file',
      problem: false,
      live: true,
    });
  });
  it('puts a problem ahead of everything else', () => {
    const busy = { ...quiet, agent: 'x', saving: true, dirty: true };
    expect(fileStatus({ ...busy, conflict: true })).toMatchObject({ problem: true });
    expect(fileStatus({ ...busy, conflict: true }).text).toMatch(/Changed on disk/);
    expect(fileStatus({ ...busy, error: 'gone' }).text).toBe('Not read: gone');
    expect(fileStatus({ ...busy, conflict: true, saveError: 'full' }).text).toBe('Not saved: full');
  });
});
