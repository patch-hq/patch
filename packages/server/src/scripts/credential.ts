// `patch-server credential --label <name> [--out <file>]` — a surface
// credential for something on this machine (a scheduled check, an agent driving
// the web app), issued by the RUNNING server without approval from another
// device (spec/10 § Local credentials). Reading the server's local-admin secret
// out of its sealed store is the proof. Same label again renews the same device.
//
// Run through the launcher, so the data directory is the running server's own.

import { chmodSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { askLocalServer } from '@patch/wire/local-server';
import { defaultServerHome } from '../config.js';
import { LOCAL_ADMIN_HEADER, readLocalAdminToken } from '../local-admin.js';

function fail(message: string): never {
  process.stderr.write(`patch-server credential: ${message}\n`);
  process.exit(1);
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith('--')) fail(`${name} needs a value`);
  return v;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const label = flag(args, '--label') ?? fail('--label <name> is required');
  const out = flag(args, '--out');
  const dataDir = process.env['PATCH_DATA_DIR'] ?? join(defaultServerHome(), 'data');
  let token: string;
  try {
    token = readLocalAdminToken(dataDir);
  } catch (e) {
    fail((e as Error).message);
  }
  const res = await askLocalServer<Record<string, unknown>>(dataDir, '/api/auth/local/credential', {
    body: { label },
    headers: { [LOCAL_ADMIN_HEADER]: token },
  }).catch((e: Error) => fail(e.message));
  const credential = res.json['credential'];
  if (res.status !== 200 || typeof credential !== 'string') {
    fail(
      `server refused (${res.status}): ${String(res.json['error'] ?? JSON.stringify(res.json))}`,
    );
  }
  if (!out) {
    process.stdout.write(`${credential}\n`);
    return;
  }
  const tmp = `${out}.tmp.${process.pid}`;
  writeFileSync(tmp, `${credential}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, out);
  process.stderr.write(`patch-server credential: wrote ${out}\n`);
}

void main();
