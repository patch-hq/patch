// The key that locks the account's secrets was a file beside them. It moves to the computer's own key store, and
// the file goes only once the store has given the same key back.

import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { decrypt } from '../secrets-key/index.js';
import { keyFromText } from '../secrets-key/store.js';
import type { Upgrade } from './index.js';

export const secretsKey: Upgrade = {
  name: 'the secrets key is out of the data folder',
  run(ctx) {
    const file = join(ctx.accountDir(), 'secrets.key');
    if (!existsSync(file)) return;
    const store = ctx.keyStore();
    const key = keyFromText(readFileSync(file, 'utf8'));
    const held = store.get();
    if (held !== undefined && !held.equals(key)) {
      ctx.logger.warn({ file }, 'upgrade: the secrets have a newer key; the old one is left');
      return;
    }
    const secrets = join(ctx.accountDir(), 'secrets.json');
    try {
      if (existsSync(secrets)) decrypt(key, readFileSync(secrets, 'utf8'), secrets);
    } catch (err) {
      ctx.logger.error({ err, file }, 'upgrade: this key does not open the secrets; it is left');
      return;
    }
    store.set(key);
    if (!store.get()?.equals(key)) throw new Error('the stored key did not read back the same');
    rmSync(file);
  },
};
