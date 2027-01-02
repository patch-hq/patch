// A host was called a daemon: saved records name one by `daemonId`.

import { join } from 'node:path';
import { editJson, editJsonIn, isRecord, type Raw } from './saved-json.js';
import type { Upgrade } from './index.js';

export function withHostNames(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withHostNames);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, v]) => [
      key === 'daemonId' && !('hostId' in value) ? 'hostId' : key,
      withHostNames(v),
    ]),
  );
}

const rename = (raw: Raw): Raw => withHostNames(raw) as Raw;

export const hostNames: Upgrade = {
  name: 'saved records say host',
  run(ctx) {
    editJson(join(ctx.dataDir, 'registry.json'), ctx.logger, (raw) => {
      const next = rename(raw);
      const accountId = isRecord(next['account']) ? next['account']['accountId'] : undefined;
      // The first releases had one account and did not say whose a phone's push token was.
      if (Array.isArray(next['pushTokens']))
        next['pushTokens'] = next['pushTokens'].map((t) => ({ accountId, ...(t as Raw) }));
      return next;
    });
    const account = ctx.accountDir();
    for (const dir of ['jobs', 'append', 'held', 'queued', 'inflight', 'pending', 'exec-fires'])
      editJsonIn(join(account, dir), ctx.logger, rename);
    editJson(join(account, 'new-chat-drafts.json'), ctx.logger, rename);
  },
};
