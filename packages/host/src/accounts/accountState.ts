import { join } from 'node:path';
import type { Logger } from 'pino';
import { AccountChooser, AccountDirectory } from './accountChoice.js';
import { AccountLedger, readLedgerFile, writeLedgerFile } from './ledger.js';

/** The host's one record of spent accounts, the providers' account lists, and the question of which runs. */
export interface AccountState {
  directory: AccountDirectory;
  ledger: AccountLedger;
  chooser: AccountChooser;
}

export function createAccountState(o: { patchHome: string; logger: Logger }): AccountState {
  const path = join(o.patchHome, 'account-availability.json');
  const directory = new AccountDirectory();
  const ledger = new AccountLedger({
    initial: readLedgerFile(path),
    poolOf: (id) => directory.poolOf(id),
  });
  ledger.onChange(() => {
    try {
      writeLedgerFile(path, ledger.entries());
    } catch (err) {
      o.logger.error(
        { err: (err as Error).message },
        'spent accounts could not be saved; they hold until the host restarts',
      );
    }
  });
  return { directory, ledger, chooser: new AccountChooser(directory, ledger) };
}
