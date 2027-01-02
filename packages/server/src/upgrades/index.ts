// Bringing a data folder another version left up to this one (spec/01 § Upgrades). One ordered list: the folder
// records how many of the steps it has had, and the rest run in order before anything else opens a file.
//
// A new step goes at the end. None is ever removed, reordered or changed in what it means: a folder from any
// version is brought up to date by running the ones it has not had. Every folder from before this list starts at
// the first, whatever it holds, so a step leaves alone what is already in the shape it makes.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { z } from 'zod';
import { ACCOUNTS_FILE, accountDirOf, UPGRADES_FILE, writeJsonDurable } from '../account-data.js';
import { readSaved } from '../saved-file.js';
import { defaultKeysDir, platformKeyStore, type AccountKeyStore } from '../secrets-key/index.js';
import { accountFolder } from './account-folder.js';
import { chatList } from './chat-list.js';
import { hostNames } from './host-names.js';
import { jobGoals, jobSubscriptions } from './jobs.js';
import { prompts } from './prompts.js';
import { secretsKey } from './secrets-key.js';
import { agentAccess, deepInfra, oldSwitches } from './settings.js';
import { webhookAddresses } from './webhook-addresses.js';

export interface UpgradeContext {
  dataDir: string;
  /** The account's folder; there is one once `accountFolder` has run. */
  accountDir(): string;
  keyStore(): AccountKeyStore;
  logger: Logger;
}

export interface Upgrade {
  /** What is true of a folder that has had it. */
  name: string;
  run(ctx: UpgradeContext): void | Promise<void>;
}

const UPGRADES: readonly Upgrade[] = [
  accountFolder,
  hostNames,
  secretsKey,
  webhookAddresses,
  jobGoals,
  jobSubscriptions,
  oldSwitches,
  prompts,
  deepInfra,
  agentAccess,
  chatList,
];

const Done = z.object({ done: z.number().int().nonnegative() });

/**
 * Runs the steps this folder has not had. One that fails is logged and ends the run there: the server still
 * starts, and the next start tries it again.
 */
export async function upgradeDataFolder(
  dataDir: string,
  logger: Logger,
  opts: { keyStore?: () => AccountKeyStore; upgrades?: readonly Upgrade[] } = {},
): Promise<void> {
  const upgrades = opts.upgrades ?? UPGRADES;
  const file = join(dataDir, UPGRADES_FILE);
  const record = (done: number): void => writeJsonDurable(file, { done });
  // Every version has written the registry or the account's folder on its first start.
  if (!existsSync(join(dataDir, 'registry.json')) && !existsSync(join(dataDir, ACCOUNTS_FILE))) {
    record(upgrades.length);
    return;
  }
  const accountDir = (): string => {
    const dir = accountDirOf(dataDir);
    if (dir === null) throw new Error(`${dataDir} has no account folder`);
    return dir;
  };
  const ctx: UpgradeContext = {
    dataDir,
    accountDir,
    keyStore:
      opts.keyStore ??
      (() => platformKeyStore({ accountDir: accountDir(), dataDir, keysDir: defaultKeysDir() })),
    logger,
  };
  const had = readSaved(file, Done, logger)?.done ?? 0;
  for (const [i, upgrade] of upgrades.entries()) {
    if (i < had) continue;
    const started = Date.now();
    try {
      await upgrade.run(ctx);
    } catch (err) {
      logger.error(
        { err, upgrade: upgrade.name },
        'upgrade: failed; tried again on the next start',
      );
      return;
    }
    record(i + 1);
    logger.info({ upgrade: upgrade.name, ms: Date.now() - started }, 'upgrade: done');
  }
}
