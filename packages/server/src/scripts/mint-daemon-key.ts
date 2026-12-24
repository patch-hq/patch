// Dev/test fixture: register a host WITHOUT the QR flow.
//
// Companion to mint-surface-jwt.ts. The web dev-auth harness mints a `web`
// surface credential; this script does the host half so the special threads
// (Manager) actually appear in the running app:
//   1) read the SAME user keypair the surface fixture persisted
//      (--keypair) so the daemonKey is signed by the same
//      account the server's registry was bootstrapped with
//   2) bootstrap the singleton account in <dataDir>/registry.json if absent
//   3) mint a long-lived daemon-key EdDSA-JWT (signed by the user private key)
//   4) record it in the registry via setDaemonKey — REQUIRED: the server's WS
//      hello gate rejects a host whose hostId has no DaemonKeyRecord
//   5) write the daemonKey into <patchHome> (HOST_KEY_FILE) so the host picks it up
//      on boot instead of falling into the QR registration flow
//
// IMPORTANT ordering: run this BEFORE the server boots. The server loads
// registry.json into memory once at startup, so setDaemonKey must already be
// on disk when it starts (same constraint as the account bootstrap).
//
// NO FALLBACKS: missing keypair / data dir / args crash loudly.
//
// Invocation:
//   pnpm --filter @patch/server fixtures:mint-daemon-key \
//     --data-dir /path/.dev-data --keypair /path/fixtures/user-keypair.json \
//     --patch-home /path/.dev-data/home \
//     --daemon-id dev-daemon-1 --label local-dev

import { existsSync, writeFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { HOST_KEY_FILE, mintDaemonKey } from '@patch/auth';
import { Registry } from '../registry.js';
import { loadKeypair } from './fixture-keypair.js';

function fail(msg: string): never {
  process.stderr.write(`mint-daemon-key: ${msg}\n`);
  process.exit(1);
}

function parseArgs(argv: string[]): {
  dataDir: string;
  keypair: string;
  patchHome: string | null;
  hostId: string;
  label: string;
} {
  const args = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a || !a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) fail(`flag --${key} requires a value`);
    args.set(key, next);
    i++;
  }
  const dataDir = args.get('data-dir') ?? process.env.PATCH_DATA_DIR;
  if (!dataDir) fail('--data-dir <path> or PATCH_DATA_DIR env is required (NO FALLBACK)');
  if (!existsSync(dataDir!)) fail(`data dir does not exist: ${dataDir} (NO FALLBACK)`);
  if (!statSync(dataDir!).isDirectory()) fail(`data dir is not a directory: ${dataDir}`);
  const keypair = args.get('keypair');
  if (!keypair) fail('--keypair <file> is required (keep it outside --data-dir)');
  return {
    dataDir: dataDir!,
    keypair: keypair!,
    patchHome: args.get('patch-home') ?? null,
    hostId: args.get('daemon-id') ?? 'dev-daemon-1',
    label: args.get('label') ?? 'local-dev',
  };
}

/** Atomic write of the host's key into its home, mode 0600. */
function writeDaemonKeyFile(patchHome: string, credential: string): string {
  const path = join(patchHome, HOST_KEY_FILE);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, credential, { encoding: 'utf8', mode: 0o600 });
  renameSync(tmp, path);
  return path;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const keypair = loadKeypair(args.keypair);

  const registry = Registry.load(args.dataDir);
  // Dev/test fixture: seed the registry with this script's own keypair so it
  // can mint a daemonKey. Idempotent across re-runs.
  if (registry.getAccount() === null) {
    registry.bootstrapAccount({ keypair });
  }

  const daemonKey = await mintDaemonKey({
    userPrivateKey: keypair.privateKey,
    hostId: args.hostId,
    label: args.label,
  });

  // REQUIRED so the server's WS hello gate accepts this host.
  registry.setDaemonKey({
    hostId: args.hostId,
    publicKey: keypair.publicKey,
    issuedAt: Date.now(),
  });

  let daemonKeyPath: string | null = null;
  if (args.patchHome) {
    daemonKeyPath = writeDaemonKeyFile(args.patchHome, daemonKey);
  }

  process.stdout.write(
    JSON.stringify(
      {
        hostId: args.hostId,
        label: args.label,
        accountPublicKey: keypair.publicKey,
        daemonKeyPath,
        daemonKey,
      },
      null,
      2,
    ) + '\n',
  );
}

main().catch((err: Error) => fail(err.stack ?? err.message));
