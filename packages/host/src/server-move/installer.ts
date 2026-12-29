// Installing the server on this machine for a move, and starting it. The
// release comes from the old server's own downloads and is checked against the
// signed release manifest before anything runs; the service is written by the
// release's own installer and started here, so a move never depends on a
// desktop app being open.

import { createHash } from 'node:crypto';
import { checkReleaseFile } from '@patch/auth';
import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ServerInstaller } from './mover.js';
import { freePort } from '../installer/join.js';
import { fetchRelease } from '../update/manifest.js';

const run = promisify(execFile);
const LABEL = 'io.github.patch-hq.server';

export interface InstallerOptions {
  /** The old server's HTTP address as this host reaches it. */
  base: () => string;
  /** This host's version: a server older than it is not installed. */
  version: string;
  platform?: NodeJS.Platform;
  uid?: number;
  fetchImpl?: typeof fetch;
  /** The key a test signs its release with; absent ⇒ the project's. */
  releasePublicKey?: string;
  /** Run a command, with `input` on its stdin; replaced in tests so nothing real is touched. */
  exec?: (cmd: string, args: string[], input?: string) => Promise<void>;
}

/** Set `KEY=value` in a dotenv-style file, replacing any line that already sets it. */
export function setEnvLine(file: string, key: string, value: string): void {
  const kept = existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter((l) => !l.startsWith(`${key}=`) && l !== '')
    : [];
  writeFileSync(file, `${[...kept, `${key}=${value}`].join('\n')}\n`, { mode: 0o600 });
}

async function healthy(port: number): Promise<boolean> {
  try {
    return (
      await fetch(`http://127.0.0.1:${port}/api/healthz`, { signal: AbortSignal.timeout(1500) })
    ).ok;
  } catch {
    return false;
  }
}

export function createServerInstaller(o: InstallerOptions): ServerInstaller {
  const fetchImpl = o.fetchImpl ?? fetch;
  const platform = o.platform ?? process.platform;
  const exec =
    o.exec ??
    (async (cmd, args, input) => {
      if (input === undefined) return void (await run(cmd, args, { maxBuffer: 16 * 1024 * 1024 }));
      await new Promise<void>((resolve, reject) => {
        const child = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'pipe'] });
        let err = '';
        child.stderr.on('data', (c: Buffer) => (err += c));
        child.on('error', reject);
        child.on('close', (code) =>
          code === 0 ? resolve() : reject(new Error(err.trim() || `${cmd} exited ${code}`)),
        );
        child.stdin.end(input);
      });
    });

  const download = async (url: string): Promise<Buffer> => {
    const res = await fetchImpl(url);
    if (!res.ok) throw new Error(`could not download ${url}: HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  };

  return {
    async prepare({ home }) {
      const manifest = await fetchRelease({
        serverUrl: o.base(),
        version: o.version,
        fetchImpl,
        ...(o.releasePublicKey ? { releasePublicKey: o.releasePublicKey } : {}),
      });
      const tarball = await download(
        `${o.base().replace(/\/+$/, '')}/api/server-release/patch-server.tar.gz`,
      );
      checkReleaseFile(
        manifest,
        'patch-server.tar.gz',
        createHash('sha256').update(tarball).digest('hex'),
      );
      const work = await mkdtemp(join(tmpdir(), 'patch-server-move-'));
      try {
        await writeFile(join(work, 'release.tar.gz'), tarball);
        await exec('tar', ['-xzf', join(work, 'release.tar.gz'), '-C', work]);
        const dir = readdirSync(work, { withFileTypes: true }).find(
          (d) => d.isDirectory() && existsSync(join(work, d.name, 'install')),
        );
        if (!dir) throw new Error('the server release has no installer in it');
        await mkdir(home, { recursive: true });
        await exec('sh', [join(work, dir.name, 'install'), '--home', home, '--no-start']);
      } finally {
        await rm(work, { recursive: true, force: true });
      }
      const env = join(home, 'server.env');
      const port = Number(/^PORT=(\d+)/m.exec(readFileSync(env, 'utf8'))?.[1]);
      if (await healthy(port)) {
        setEnvLine(env, 'PORT', String(await freePort()));
      }
    },

    async importKeys({ home, dataDir, keys }) {
      // The installed release's own launcher, which keeps the keys where that server will look.
      await exec(
        join(home, 'current', 'patch-server'),
        ['key', 'import', '--data', dataDir],
        JSON.stringify(keys),
      );
    },

    async start({ home, config }) {
      const env = join(home, 'server.env');
      for (const [k, v] of Object.entries(config)) setEnvLine(env, k, v);
      const port = Number(/^PORT=(\d+)/m.exec(readFileSync(env, 'utf8'))?.[1]);
      if (platform === 'darwin') {
        const domain = `gui/${o.uid ?? process.getuid?.() ?? 501}`;
        await exec('launchctl', ['enable', `${domain}/${LABEL}`]);
        await exec('launchctl', ['bootstrap', domain, join(home, 'agent.plist')]);
      } else {
        await exec('systemctl', ['--user', 'enable', 'patch-server.socket', 'patch-server']);
        await exec('systemctl', ['--user', 'start', 'patch-server.socket']);
        await exec('systemctl', ['--user', 'start', 'patch-server']);
      }
      for (let i = 0; i < 90; i++) {
        if (await healthy(port)) return;
        await new Promise((r) => setTimeout(r, 1000));
      }
      throw new Error(
        `the server did not answer on port ${port} within 90s; see ${join(home, 'logs', 'server.log')}`,
      );
    },
  };
}
