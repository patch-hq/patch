import type { WireEvent } from '@patch/wire';

/** Longest message text the search index keeps; the rest of a longer message is not searchable. */
export const MAX_INDEXED_CHARS = 20_000;

export interface RecordMessage {
  seq: number;
  role: 'user' | 'assistant';
  /** Whitespace collapsed, so a phrase matches across a line break. */
  text: string;
  /** When it was written (ms epoch), or null when unrecorded. */
  createdAt: number | null;
}

/** Seqs are numbered from 0 and fit under this; the search index packs a seq into 32 bits. */
export const SEQ_LIMIT = 2 ** 32;

/** The seq of a record entry, or null when it has none the index can hold. */
export function seqOf(event: WireEvent): number | null {
  const { seq } = event as { seq?: unknown };
  return typeof seq === 'number' && Number.isInteger(seq) && seq >= 0 && seq < SEQ_LIMIT
    ? seq
    : null;
}

/** The spoken message a record entry holds, or null for anything else. */
export function messageOf(event: WireEvent): RecordMessage | null {
  if (event.type !== 'chat.message') return null;
  if (event.role !== 'user' && event.role !== 'assistant') return null;
  const seq = seqOf(event);
  const { content } = event as { content?: unknown };
  if (seq === null || typeof content !== 'string') return null;
  const text = content.replace(/\s+/g, ' ').trim().slice(0, MAX_INDEXED_CHARS);
  if (text.length === 0) return null;
  const createdAt = (event as { createdAt?: unknown }).createdAt;
  return {
    seq,
    role: event.role,
    text,
    createdAt: typeof createdAt === 'number' && Number.isInteger(createdAt) ? createdAt : null,
  };
}
