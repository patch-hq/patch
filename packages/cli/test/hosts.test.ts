// `patch hosts *` (spec/17 § Hosts and the CLI).
//
// There was no `hosts` command group at all, so hosts were unreachable from
// the host a person was sitting on.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Command } from 'commander';
import { registerHostsCommands } from '../src/commands/hosts.js';

function build(): Command {
  const program = new Command();
  program.exitOverride();
  registerHostsCommands(program);
  return program;
}

function hostsCmd(program: Command): Command {
  const cmd = program.commands.find((c) => c.name() === 'hosts');
  assert.ok(cmd, 'hosts command group is registered');
  return cmd;
}

test('hosts remove REQUIRES --host, so a revocation is never aimed by default', () => {
  const remove = hostsCmd(build()).commands.find((c) => c.name() === 'remove');
  assert.ok(remove);
  const hostOpt = remove.options.find((o) => o.long === '--host');
  assert.ok(hostOpt, '--host option exists');
  assert.equal(hostOpt.required, true, '--host is required on remove');
});

test('pickHost: an empty --host names no host, even with one host registered', async () => {
  const { pickHost } = await import('@patch/wire');
  const hosts = [{ hostId: 'd-abc', hostName: 'mac', online: true }];
  assert.throws(() => pickHost(hosts, ''), /host must not be empty/);
  assert.equal(pickHost(hosts, 'mac'), 'd-abc');
  assert.equal(pickHost(hosts, 'd-a'), 'd-abc');
});

test('pickHost: a name matches ignoring case, and an exact name wins over a folded one', async () => {
  const { pickHost } = await import('@patch/wire');
  const hosts = [
    { hostId: 'd-abc', hostName: 'Netcup', online: true },
    { hostId: 'd-def', hostName: 'Mac', online: true },
  ];
  assert.equal(pickHost(hosts, 'netcup'), 'd-abc');
  assert.equal(pickHost(hosts, ' MAC '), 'd-def');
  const both = [...hosts, { hostId: 'd-ghi', hostName: 'netcup', online: true }];
  assert.equal(pickHost(both, 'netcup'), 'd-ghi');
});

test('pickHost: two hosts differing only by name case are ambiguous, never resolved by id prefix', async () => {
  const { pickHost } = await import('@patch/wire');
  const hosts = [
    { hostId: 'd-abc', hostName: 'Netcup', online: true },
    { hostId: 'd-def', hostName: 'NETCUP', online: true },
    { hostId: 'netcup-123', hostName: 'other', online: true },
  ];
  assert.throws(() => pickHost(hosts, 'netcup'), /ambiguous.*d-abc.*d-def/);
});

test('pickHost: a hostId prefix matches ignoring case, and an ambiguous prefix still errors', async () => {
  const { pickHost } = await import('@patch/wire');
  const hosts = [
    { hostId: '01KABCDEF', hostName: 'a', online: true },
    { hostId: '01KXYZ123', hostName: 'b', online: true },
  ];
  assert.equal(pickHost(hosts, '01kabc'), '01KABCDEF');
  assert.equal(pickHost(hosts, '01kAbC'), '01KABCDEF');
  assert.throws(() => pickHost(hosts, '01k'), /ambiguous/);
});

test('withHost: a remote call carries its machine id in the body, a local one does not', async () => {
  const { withHost } = await import('../src/commands/hosts.js');
  assert.deepEqual(withHost({}, 'd-abc'), { hostId: 'd-abc' });
  assert.deepEqual(withHost({ componentId: 'x' }, 'd-abc'), { componentId: 'x', hostId: 'd-abc' });
  assert.deepEqual(withHost({ componentId: 'x' }, undefined), { componentId: 'x' });
});
