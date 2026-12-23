import { describe, it, expect } from 'vitest';
import { startFolders, takeTerminalCommand, terminalRoute } from '../src/lib/hostTerminal';

describe('startFolders', () => {
  it('is the host`s roots then recents, each once, in order', () => {
    expect(startFolders(['/p/a', '/p/b'], ['/p/c', '/p/a'])).toEqual(['/p/a', '/p/b', '/p/c']);
    expect(startFolders([], [])).toEqual([]);
  });
});

describe('terminalRoute', () => {
  it('a ticket the app did not issue carries no command', () => {
    expect(takeTerminalCommand('1', 'd1', undefined)).toBeUndefined();
    expect(takeTerminalCommand(undefined, 'd1', undefined)).toBeUndefined();
  });

  it('a ticket holds once, for the host and folder it was issued for', () => {
    const { run } = terminalRoute('d1', '/x', 'ls').params;
    expect(takeTerminalCommand(run, 'd2', '/x')).toBeUndefined();
    expect(takeTerminalCommand(run, 'd1', '/y')).toBeUndefined();
    expect(takeTerminalCommand(run, 'd1', '/x')).toBe('ls');
    expect(takeTerminalCommand(run, 'd1', '/x')).toBeUndefined();
  });

  it('carries only the parameters it was given', () => {
    expect(terminalRoute('d1')).toEqual({
      pathname: '/hosts/[hostId]/terminal',
      params: { hostId: 'd1' },
    });
    const { run, ...rest } = terminalRoute('d1', '/x', 'ls').params;
    expect(rest).toEqual({ hostId: 'd1', folder: '/x' });
    expect(takeTerminalCommand(run, 'd1', '/x')).toBe('ls');
  });
});
