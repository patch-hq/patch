// spec/02 § Runtime and installation: any process of this user can send the host SIGUSR1, and Node
// answers it by opening a debugger that runs whatever it is told inside the process.

import { afterAll, beforeAll, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveChild } from '../src/bootResolve.js';
import {
  launchdPlist,
  systemdUnit,
  type ServiceDefinition,
} from '../src/installer/service/index.js';

let dir: string;
let def: ServiceDefinition;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-debugger-'));
  const programPath = join(dir, 'host.mjs');
  // Stands in for the host: says it is up, then on request where its debugger listens.
  writeFileSync(
    programPath,
    `import { url } from 'node:inspector';
     process.stdin.on('data', () => { console.log(String(url())); process.exit(); });
     console.log('up');`,
  );
  def = { nodePath: process.execPath, programPath, home: dir, uid: 501, env: { USER: 'u' } };
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const launched: [string, () => string[]][] = [
  [
    'the LaunchAgent',
    () => {
      const list = /ProgramArguments<\/key>\s*<array>(.*?)<\/array>/s.exec(launchdPlist(def))![1]!;
      return [...list.matchAll(/<string>(.*?)<\/string>/g)].map((m) => m[1]!);
    },
  ],
  ['the systemd unit', () => /^ExecStart=(.*)$/m.exec(systemdUnit(def))![1]!.split(' ')],
];

it.each(launched)('%s starts a host no signal can open a debugger in', async (_name, command) => {
  const [node, ...args] = command();
  const host = spawn(node!, args, { stdio: ['pipe', 'pipe', 'ignore'] });
  try {
    await once(host.stdout, 'data');
    process.kill(host.pid!, 'SIGUSR1');
    await new Promise((r) => setTimeout(r, 500));
    host.stdin.write('?');
    expect(String((await once(host.stdout, 'data'))[0]).trim()).toBe('undefined');
  } finally {
    host.kill('SIGKILL');
  }
});

it('starts the children that hold a chat’s credentials the same way', () => {
  expect(resolveChild('turn-runner').args).toContain('--disable-sigusr1');
});
