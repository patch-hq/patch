// The phone's outbox on disk (spec/12 § Guaranteed input delivery): every turn
// the user sent and the host has not yet taken stays here until the host
// acknowledges it, so a restart — a crash, an OTA reload, the OS killing the
// app mid-call — cannot lose a message that was still uploading an image or
// waiting for the link. `sendQueue` writes and clears it; `restoreOutbox`
// (called once at start-up) puts what is left back through the same queue.
// MMKV is already how the credential persists, so a failure to write throws.

import { store } from './credential';
import type { OutgoingFile } from './sendQueue';

const OUTBOX_KEY = 'patch.outbox.v1';

/** What survives a restart of a turn: everything except the in-flight promise. */
interface StoredTurn {
  chatId: string;
  localId: string;
  text: string;
  files: Omit<OutgoingFile, 'refPromise'>[];
  disabledTools: string[];
  /** How the turn was sent, so a restart delivers it the same way. */
  afterTurn?: boolean;
  interrupt?: boolean;
}

function read(): StoredTurn[] {
  const raw = store().getString(OUTBOX_KEY);
  if (raw === undefined || raw === '') return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error('outbox: stored value is not a list');
  return parsed as StoredTurn[];
}

function write(turns: StoredTurn[]): void {
  if (turns.length === 0) store().remove(OUTBOX_KEY);
  else store().set(OUTBOX_KEY, JSON.stringify(turns));
}

export function rememberTurn(turn: StoredTurn): void {
  const rest = read().filter((t) => !(t.chatId === turn.chatId && t.localId === turn.localId));
  write([...rest, turn]);
}

export function forgetTurn(chatId: string, localId: string): void {
  const turns = read();
  const rest = turns.filter((t) => !(t.chatId === chatId && t.localId === localId));
  if (rest.length !== turns.length) write(rest);
}

export function storedTurns(): StoredTurn[] {
  return read();
}

/** Test seam. */
export function _clearOutbox(): void {
  store().remove(OUTBOX_KEY);
}
