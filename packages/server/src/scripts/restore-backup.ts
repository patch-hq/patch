// `patch-server restore-backup --from <backup folder> --to <new data folder> [--snapshot <id>]`: put a snapshot
// back as a data folder. The target must be empty; the newest snapshot is used unless one is named.

import { restoreSnapshot } from '../backup/restore.js';

function fail(message: string): never {
  process.stderr.write(`restore-backup: ${message}\n`);
  process.exit(1);
}

function flag(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
}

const from = flag('from');
const to = flag('to');
if (!from || !to)
  fail('usage: restore-backup --from <backup folder> --to <new data folder> [--snapshot <id>]');
try {
  const manifest = restoreSnapshot(from, to, flag('snapshot'));
  process.stdout.write(`restored snapshot ${manifest.id} into ${to}\n`);
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}
