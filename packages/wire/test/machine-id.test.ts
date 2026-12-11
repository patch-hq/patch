import { describe, expect, it } from 'vitest';
import { hashedMachineId, readMachineId } from '../src/machine-id.js';

const IOREG = '  | {\n  |   "IOPlatformUUID" = "AAAA-BBBB-CCCC"\n  | }\n';

describe('readMachineId', () => {
  it('reads the IOPlatformUUID on a Mac', () => {
    expect(readMachineId('darwin', () => IOREG)).toBe('AAAA-BBBB-CCCC');
  });
  it('reads /etc/machine-id on Linux', () => {
    expect(
      readMachineId(
        'linux',
        () => '',
        (p) => (p === '/etc/machine-id' ? 'abc123\n' : ''),
      ),
    ).toBe('abc123');
  });
  it('is undefined where it cannot be read, never a guess', () => {
    const fail = (): string => {
      throw new Error('no');
    };
    expect(readMachineId('darwin', fail)).toBeUndefined();
    expect(readMachineId('linux', () => '', fail)).toBeUndefined();
    expect(readMachineId('darwin', () => 'nothing here')).toBeUndefined();
    expect(readMachineId('win32')).toBeUndefined();
  });
});

describe('hashedMachineId', () => {
  it('is the same on both sides for one id and differs between machines', () => {
    expect(hashedMachineId('A')).toBe(hashedMachineId('A'));
    expect(hashedMachineId('A')).not.toBe(hashedMachineId('B'));
    expect(hashedMachineId('A')).toMatch(/^[0-9a-f]{64}$/);
    expect(hashedMachineId('A')).not.toContain('A');
  });
  it('is undefined for no id', () => {
    expect(hashedMachineId(undefined)).toBeUndefined();
  });
});
