// What a reattaching host needs of an ACP process that the runner's logs do not hold on their own: the
// session the agent opened and how far the host has got through its prompts. Kept beside them in the
// runner's directory, so it lives and goes with the process.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NewSessionResponse } from '@agentclientprotocol/sdk';
import { readJson, writeJsonAtomic } from '../../durableTurn.js';
import { RUNNER_IN } from '../../turnRunner.js';

const RECORD = 'acp.json';

export interface AcpRecord {
  /** The agent's own id for the session. */
  sessionId: string;
  /** What the agent answered when the session opened: its modes, models and config options. */
  session: NewSessionResponse & { models?: unknown };
  /** Whether the agent takes images in a prompt. */
  image: boolean;
  /** The highest prompt request the host has seen answered and handled. */
  doneThrough: number;
  /** The tools the user has allowed for as long as the process runs. */
  allowed?: string[];
}

export const writeRecord = (dir: string, record: AcpRecord): void =>
  writeJsonAtomic(join(dir, RECORD), record);

/** A prompt the previous host sent that it had not seen answered and handled. */
export interface OpenPrompt {
  id: number;
  uuid: string;
}

/** What a process left on disk, read back by the host that takes it over. */
export interface Recovered {
  record: AcpRecord;
  /** The highest request id the previous host used. */
  maxRequestId: number;
  openPrompts: OpenPrompt[];
  /** The messages the agent was sent. */
  given: Set<string>;
  /** Ids of the agent's own requests that the previous host answered. */
  answered: Set<number | string>;
}

export function recover(dir: string): Recovered {
  const record = readJson<AcpRecord>(join(dir, RECORD));
  if (record === undefined) throw new Error(`the ACP session record is missing from ${dir}`);
  const recovered: Recovered = {
    record,
    maxRequestId: -1,
    openPrompts: [],
    given: new Set(),
    answered: new Set(),
  };
  const sent = join(dir, RUNNER_IN);
  if (!existsSync(sent)) return recovered;
  for (const line of readFileSync(sent, 'utf8').split('\n')) {
    if (line === '') continue;
    const m = JSON.parse(line) as {
      id?: number | string;
      method?: string;
      params?: { _meta?: { patchMessage?: string } };
    };
    if (m.id === undefined) continue;
    if (m.method === undefined) recovered.answered.add(m.id);
    else if (typeof m.id === 'number') {
      recovered.maxRequestId = Math.max(recovered.maxRequestId, m.id);
      const uuid = m.params?._meta?.patchMessage;
      if (m.method !== 'session/prompt' || uuid === undefined) continue;
      recovered.given.add(uuid);
      if (m.id > record.doneThrough) recovered.openPrompts.push({ id: m.id, uuid });
    }
  }
  return recovered;
}
