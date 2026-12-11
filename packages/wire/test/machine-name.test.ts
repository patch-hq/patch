import { describe, expect, it } from 'vitest';
import { machineName } from '../src/machine-name.js';

describe('machineName', () => {
  it('a Mac is called what its owner named it, not its network hostname', () => {
    const run = (cmd: string): string => (cmd.endsWith('scutil') ? "Tom's MacBook Pro\n" : '');
    expect(machineName(run, 'darwin', 'WC-M-K0X7P0RV6C')).toBe("Tom's MacBook Pro");
  });
  it('a serial-number computer name is replaced by the Mac model', () => {
    const run = (cmd: string): string =>
      cmd.endsWith('scutil')
        ? 'WC-M-K0X7P0RV6C\n'
        : 'Hardware:\n\n    Hardware Overview:\n\n      Model Name: MacBook Pro\n';
    expect(machineName(run, 'darwin', 'WC-M-K0X7P0RV6C')).toBe('MacBook Pro');
  });
  it('a Mac with no Computer Name set keeps its hostname, minus .local', () => {
    expect(machineName(() => '', 'darwin', 'Toms-MacBook-Pro-7.local')).toBe('Toms-MacBook-Pro-7');
  });
  it('Linux uses the pretty hostname, then the hostname without its domain', () => {
    expect(machineName(() => 'Study Box\n', 'linux', 'ubuntu-1')).toBe('Study Box');
    const fail = (): string => {
      throw new Error('no hostnamectl');
    };
    expect(machineName(fail, 'linux', 'box.example.com')).toBe('box');
  });
});
