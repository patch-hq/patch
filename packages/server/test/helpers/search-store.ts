import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatLogStore } from '../../src/chat-log-store.js';

/** A log store on a fresh data directory, which is what carries the search index. */
export function searchStore(dataDir = mkdtempSync(join(tmpdir(), 'patch-search-'))): ChatLogStore {
  return new ChatLogStore({
    dataDir,
    logger: { warn: () => undefined },
  });
}
