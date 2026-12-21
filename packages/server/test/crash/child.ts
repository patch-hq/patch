// The process a crash test kills: it writes the way the server does, says what was acknowledged, and dies
// without closing anything. Run by `crash.ts`; never imported.

import { appendFileSync } from 'node:fs';
import pino from 'pino';
import { openStore } from '../../src/store.js';
import { BLOB_THRESHOLD_BYTES } from '../../src/record-rows.js';
import { message, row } from '../helpers/rows.js';

const [mode, accountDir] = process.argv.slice(2) as [string, string];
const say = (line: string): void => appendFileSync(1, `${line}\n`);
const die = (): never => process.kill(process.pid, 'SIGKILL') as never;
const logger = pino({ level: 'silent' });

async function records(): Promise<void> {
  const store = await openStore({ accountDir, logger, readers: 1 });
  for (let batch = 0; ; batch++) {
    const events = Array.from({ length: 20 }, (_, i) => {
      const seq = batch * 20 + i;
      return seq % 7 === 3
        ? ({
            type: 'chat.tool_result',
            chatId: 'c',
            callId: `k${seq}`,
            seq,
            result: `${seq}`.padEnd(BLOB_THRESHOLD_BYTES, 'y'),
          } as never)
        : message('c', seq);
    });
    const { acks } = await store.records.append(events);
    say(`ack ${acks[0]!.throughSeq}`);
  }
}

async function roster(): Promise<void> {
  const store = await openStore({ accountDir, logger, readers: 1 });
  for (let i = 0; ; i++) {
    await store.roster.upsert(row(`chat-${i}`));
    say(`ack ${i}`);
  }
}

async function unclosed(): Promise<void> {
  const store = await openStore({ accountDir, logger, readers: 1 });
  await store.records.append(Array.from({ length: 50 }, (_, i) => message('c', i)));
  say('ack 49');
  die();
}

const modes: Record<string, () => Promise<void>> = { records, roster, unclosed };
void modes[mode]!().catch((error) => {
  console.error(error);
  process.exit(1);
});
