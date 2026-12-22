import { describe, it, expect } from 'vitest';
import { startFolders, terminalRoute } from '../src/lib/hostTerminal';

describe('startFolders', () => {
  it('is the host`s roots then recents, each once, in order', () => {
    expect(startFolders(['/p/a', '/p/b'], ['/p/c', '/p/a'])).toEqual(['/p/a', '/p/b', '/p/c']);
    expect(startFolders([], [])).toEqual([]);
  });
});

describe('terminalRoute', () => {
  it('carries only the parameters it was given', () => {
    expect(terminalRoute('d1')).toEqual({
      pathname: '/hosts/[hostId]/terminal',
      params: { hostId: 'd1' },
    });
    expect(terminalRoute('d1', '/x', 'ls').params).toEqual({
      hostId: 'd1',
      folder: '/x',
      command: 'ls',
    });
  });
});
