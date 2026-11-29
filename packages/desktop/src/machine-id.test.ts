import { test } from 'node:test';
import assert from 'node:assert/strict';
import { machineId, rawMachineId } from './machine-id.js';

const IOREG = `+-o IOPlatformExpertDevice  <class IOPlatformExpertDevice>
    {
      "IOPlatformUUID" = "AAAA-BBBB-CCCC"
    }`;

test('macOS reads the platform UUID', () => {
  assert.equal(rawMachineId('darwin', { run: () => IOREG }), 'AAAA-BBBB-CCCC');
});

test('Windows reads MachineGuid', () => {
  const out = '    MachineGuid    REG_SZ    1234-abcd\r\n';
  assert.equal(rawMachineId('win32', { run: () => out }), '1234-abcd');
});

test('Linux reads /etc/machine-id, then the dbus copy', () => {
  const files: Record<string, string> = { '/var/lib/dbus/machine-id': 'dbus-id\n' };
  const readText = (p: string): string => {
    const v = files[p];
    if (v === undefined) throw new Error('ENOENT');
    return v;
  };
  assert.equal(rawMachineId('linux', { readText }), 'dbus-id');
});

test('a computer with no machine id is refused, not given a made-up one', () => {
  assert.throws(() => rawMachineId('darwin', { run: () => 'nothing here' }), /no machine id/);
});

test('the id is stable, never the raw machine id, and differs per computer', () => {
  const a = machineId('darwin', { run: () => IOREG });
  assert.equal(a, machineId('darwin', { run: () => IOREG }));
  assert.ok(!a.includes('AAAA'));
  assert.notEqual(a, machineId('darwin', { run: () => IOREG.replace('AAAA', 'ZZZZ') }));
});
