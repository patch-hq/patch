// The account's files were at the top of the data folder, beside the server's own. Each is renamed into
// `accounts/<folder>/`. The journal names the folder first, so a stop part way carries on into the same one.

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  ACCOUNTS_DIR,
  ACCOUNTS_FILE,
  isServerEntryName,
  mintFolder,
  registryAccountId,
  writeJsonDurable,
} from '../account-data.js';
import type { Upgrade } from './index.js';

const JOURNAL = 'account-migration.json';

export const accountFolder: Upgrade = {
  name: 'the account has its own folder',
  run({ dataDir }) {
    const top = (): string[] =>
      readdirSync(dataDir).filter((name) => name !== JOURNAL && !isServerEntryName(name));
    const journal = join(dataDir, JOURNAL);
    if (!existsSync(join(dataDir, ACCOUNTS_FILE))) {
      if (!existsSync(journal)) writeJsonDurable(journal, { folder: mintFolder() });
      const { folder } = JSON.parse(readFileSync(journal, 'utf8')) as { folder: string };
      const into = join(dataDir, ACCOUNTS_DIR, folder);
      mkdirSync(into, { recursive: true, mode: 0o700 });
      for (const name of top()) {
        const entry = lstatSync(join(dataDir, name));
        // The running server's own socket, or a link to what has already moved.
        if (entry.isSocket() || entry.isSymbolicLink()) continue;
        renameSync(join(dataDir, name), join(into, name));
      }
      writeJsonDurable(join(dataDir, ACCOUNTS_FILE), {
        version: 1,
        accounts: [{ folder, accountId: registryAccountId(dataDir) }],
      });
    }
    // An earlier release left a link at each old path for the release before it.
    for (const name of top())
      if (lstatSync(join(dataDir, name)).isSymbolicLink()) rmSync(join(dataDir, name));
    rmSync(journal, { force: true });
  },
};
