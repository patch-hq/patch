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

test('every hosts subcommand the spec names is registered', () => {
  const names = hostsCmd(build())
    .commands.map((c) => c.name())
    .sort();
  for (const expected of [
    'list',
    'get',
    'add',
    'rename',
    'folders',
    'backends',
    'models',
    'install',
    'uninstall',
    'update',
    'claude-settings',
    'memory',
    'remove',
    'replace',
  ]) {
    assert.ok(
      names.includes(expected),
      `hosts ${expected} is registered (have: ${names.join(', ')})`,
    );
  }
});

test('hosts remove REQUIRES --host, so a revocation is never aimed by default', () => {
  const remove = hostsCmd(build()).commands.find((c) => c.name() === 'remove');
  assert.ok(remove);
  const hostOpt = remove.options.find((o) => o.long === '--host');
  assert.ok(hostOpt, '--host option exists');
  assert.equal(hostOpt.required, true, '--host is required on remove');
});

test('hosts replace REQUIRES both hosts, so neither is aimed by default', () => {
  const replace = hostsCmd(build()).commands.find((c) => c.name() === 'replace');
  assert.ok(replace);
  for (const long of ['--host', '--with']) {
    assert.equal(replace.options.find((o) => o.long === long)?.required, true, `${long} required`);
  }
});

test('describeReplacePlan names each folder, which are missing, and where sessions are', async () => {
  const { describeReplacePlan } = await import('../src/commands/hosts.js');
  const text = describeReplacePlan({
    from: { hostId: 'd2', name: 'Old box' },
    to: { hostId: 'd1', name: 'New box' },
    chats: 3,
    folders: [
      { folder: '/work/a', chats: 2, present: true },
      { folder: '/work/b', chats: 1, present: false },
    ],
    missing: ['/work/b'],
    sessions: [{ provider: 'claude', path: '~/.patch/chats/<chat id>/claude', chats: 3 }],
    assumedHome: '~/.patch',
    jobs: [{ jobId: 'j1', name: 'morning digest' }],
  }).join('\n');
  assert.match(text, /New box takes over 3 chats from Old box/);
  assert.match(text, /✓ {2}\/work\/a/);
  assert.match(text, /✗ missing {2}\/work\/b/);
  assert.match(text, /claude: ~\/\.patch\/chats\/<chat id>\/claude/);
  assert.match(text, /--without-folder/);
  assert.match(text, /assume Old box keeps Patch in ~\/\.patch/);
  assert.match(text, /Jobs that move to New box:\n {2}morning digest/);
});

test('the host-scoped commands take --host, defaulting to this host', () => {
  const hosts = hostsCmd(build());
  for (const name of ['get', 'backends', 'models', 'update']) {
    const cmd = hosts.commands.find((c) => c.name() === name);
    assert.ok(cmd, `${name} exists`);
    assert.ok(
      cmd.options.some((o) => o.long === '--host'),
      `hosts ${name} accepts --host`,
    );
  }
});

test('voice devices are not managed per host: no devices or pair-device command', () => {
  const names = hostsCmd(build()).commands.map((c) => c.name());
  assert.ok(!names.includes('devices'));
  assert.ok(!names.includes('pair-device'));
});

test('folders has add and remove under it', () => {
  const folders = hostsCmd(build()).commands.find((c) => c.name() === 'folders');
  assert.ok(folders);
  const subs = folders.commands.map((c) => c.name());
  assert.ok(subs.includes('add'));
  assert.ok(subs.includes('remove'));
});

test('claude-settings has get (default) and set under it, both taking --host', () => {
  const claudeSettings = hostsCmd(build()).commands.find((c) => c.name() === 'claude-settings');
  assert.ok(claudeSettings);
  const subs = claudeSettings.commands.map((c) => c.name());
  assert.ok(subs.includes('get'));
  assert.ok(subs.includes('set'));
  for (const name of ['get', 'set']) {
    const cmd = claudeSettings.commands.find((c) => c.name() === name);
    assert.ok(cmd);
    assert.ok(
      cmd.options.some((o) => o.long === '--host'),
      `claude-settings ${name} accepts --host`,
    );
  }
});

test('memory has remove under it, taking --host', () => {
  const memory = hostsCmd(build()).commands.find((c) => c.name() === 'memory');
  assert.ok(memory);
  const remove = memory.commands.find((c) => c.name() === 'remove');
  assert.ok(remove);
  assert.ok(
    remove.options.some((o) => o.long === '--host'),
    'memory remove accepts --host',
  );
});

// spec/01 § Settings: shared settings are not a host's to change.
test('no hosts command changes a shared setting', () => {
  const names = hostsCmd(build()).commands.map((c) => c.name());
  for (const gone of ['permission-mode', 'connect', 'disconnect']) {
    assert.ok(!names.includes(gone), `hosts ${gone} is gone (have: ${names.join(', ')})`);
  }
});

test('pickHost: an empty --host names no host, even with one host registered', async () => {
  const { pickHost } = await import('../src/commands/hosts.js');
  const hosts = [{ hostId: 'd-abc', hostName: 'mac', online: true }];
  assert.throws(() => pickHost(hosts, ''), /--host must not be empty/);
  assert.equal(pickHost(hosts, 'mac'), 'd-abc');
  assert.equal(pickHost(hosts, 'd-a'), 'd-abc');
});

test('pickHost: a name matches ignoring case, and an exact name wins over a folded one', async () => {
  const { pickHost } = await import('../src/commands/hosts.js');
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
  const { pickHost } = await import('../src/commands/hosts.js');
  const hosts = [
    { hostId: 'd-abc', hostName: 'Netcup', online: true },
    { hostId: 'd-def', hostName: 'NETCUP', online: true },
    { hostId: 'netcup-123', hostName: 'other', online: true },
  ];
  assert.throws(() => pickHost(hosts, 'netcup'), /ambiguous.*d-abc.*d-def/);
});

test('pickHost: a hostId prefix matches ignoring case, and an ambiguous prefix still errors', async () => {
  const { pickHost } = await import('../src/commands/hosts.js');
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

test('isNotRelayable recognises the relay refusal so remove can point to Settings', async () => {
  const { isNotRelayable } = await import('../src/commands/hosts.js');
  assert.equal(
    isNotRelayable(
      new Error('path_not_relayable: /api/auth/revoke is not available through a host'),
    ),
    true,
  );
  assert.equal(isNotRelayable(new Error('boom')), false);
});
