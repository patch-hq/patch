// How one record entry becomes rows. The same pure function reads a live event, and a line of a chat's old
// jsonl file, so the importer and the running server cannot disagree about what a chat holds.
//
// A line is one of: an entry (an event with a numeric `seq`, carrying its `nativeRef` and `branchId`), or one of
// the side records `{turn}`, `{question, branchId?}`, `{answer}`, `{reach}` and `{parent}`. A live permission
// request or response, and a live event the server keeps nothing of but whose seq says how far a host reaches,
// become the same rows.

import { createHash } from 'node:crypto';
import {
  headCodePoints,
  LOGGED_EVENT_TYPES,
  TURN_BOUNDARY_TYPES,
  type ChatTurnEndedEvent,
  type ChatTurnStartedEvent,
  type NativeRef,
  type WireEvent,
} from '@patch/wire';
import { identityOf } from './record-keys.js';

/** A body this size or bigger is stored as a reference to a blob, as a host's own log stores it. */
export const BLOB_THRESHOLD_BYTES = 64 * 1024;
const PREVIEW_CHARS = 200;
/** The tool whose question the user answers in a card rather than approves. */
export const QUESTION_TOOL = 'AskUserQuestion';

export type PermissionRequest = Extract<WireEvent, { type: 'chat.permission_request' }>;
export type PermissionResponse = Extract<WireEvent, { type: 'chat.permission_response' }>;
export type TurnBoundary = ChatTurnStartedEvent | ChatTurnEndedEvent;
export type Outcome = 'new' | 'duplicate' | 'updated' | 'conflict' | 'ignored';

/** A body to store once under its hash, before the event that refers to it is committed. */
export interface BlobBody {
  sha: string;
  json: string;
}

export type Row =
  | {
      kind: 'event';
      chatId: string;
      seq: number;
      /** `''` when the host did not say: the root branch. */
      branch: string;
      type: string;
      ts: number | null;
      body: string;
      identity: string;
      ref: NativeRef | null;
      blob: BlobBody | null;
    }
  | { kind: 'turn'; chatId: string; boundary: TurnBoundary }
  | { kind: 'question'; chatId: string; request: PermissionRequest; branchId: string | null }
  | { kind: 'answer'; chatId: string; response: PermissionResponse }
  | { kind: 'reach'; chatId: string; seq: number }
  | { kind: 'parent'; chatId: string; parent: string };

/** The events a chat's history is made of: the transcript, as opposed to live-only frames. */
export function isTranscriptEvent(event: WireEvent): boolean {
  switch (event.type) {
    case 'chat.message':
    case 'chat.tool_call':
    case 'chat.tool_result':
    case 'chat.provider_context':
    case 'chat.context':
    case 'chat.judge_ruling':
    case 'chat.note':
    case 'chat.error':
    case 'chat.artifact':
    case 'chat.voice_handoff':
      return true;
    // A summary marked `live` is a running label, replaced by the final one.
    case 'chat.tool_run_summary':
      return event.live !== true;
    default:
      return false;
  }
}

/** The start of a result's text, so a reader that never opens the blob has something to show. */
function previewOf(result: unknown, json: string): string {
  if (typeof result === 'string') return headCodePoints(result, PREVIEW_CHARS);
  const parts: string[] = [];
  for (const b of Array.isArray(result) ? result : [result]) {
    if (typeof b !== 'object' || b === null) continue;
    const block = b as { type?: unknown; text?: unknown };
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
    else if (block.type === 'image') parts.push('[image]');
  }
  return headCodePoints(parts.length > 0 ? parts.join('\n') : json, PREVIEW_CHARS);
}

/** The event with a big tool result swapped for a reference, and the body that reference stands for. */
function externalized(event: Record<string, unknown>): { body: string; blob: BlobBody | null } {
  const result = event.result;
  const isRef = typeof result === 'object' && result !== null && '$blob' in result;
  if (event.type === 'chat.tool_result' && !isRef) {
    const json = JSON.stringify(result ?? null);
    const bytes = Buffer.byteLength(json, 'utf8');
    if (bytes >= BLOB_THRESHOLD_BYTES) {
      const sha = createHash('sha256').update(json).digest('hex');
      const ref = { $blob: sha, bytes, mime: 'application/json', preview: previewOf(result, json) };
      return { body: JSON.stringify({ ...event, result: ref }), blob: { sha, json } };
    }
  }
  return { body: JSON.stringify(event), blob: null };
}

export interface RowContext {
  /** The chat's active branch, which a question naming no branch is on. */
  activeBranchId?: string;
}

/** The row an entry becomes, or null when the record keeps nothing of it. `chatId` is the chat the entry is in. */
export function toRow(
  entry: Record<string, unknown>,
  chatId: string,
  ctx: RowContext = {},
): Row | null {
  const { turn, question, answer, reach, parent } = entry as {
    turn?: WireEvent;
    question?: PermissionRequest;
    answer?: PermissionResponse;
    reach?: unknown;
    parent?: unknown;
  };
  if (turn !== undefined) {
    return TURN_BOUNDARY_TYPES.has(turn.type) ? turnRow(turn, chatId) : null;
  }
  if (question?.type === 'chat.permission_request') {
    const branchId = (entry as { branchId?: unknown }).branchId;
    return questionRow(question, chatId, typeof branchId === 'string' ? branchId : null);
  }
  if (answer?.type === 'chat.permission_response') return answerRow(answer, chatId);
  if (typeof reach === 'number') return { kind: 'reach', chatId, seq: reach };
  if (typeof parent === 'string') return { kind: 'parent', chatId, parent };

  const event = entry as unknown as WireEvent;
  if (TURN_BOUNDARY_TYPES.has(event.type)) return turnRow(event, chatId);
  if (event.type === 'chat.permission_request') {
    if (event.request.tool !== QUESTION_TOOL) return null;
    return questionRow(event, chatId, event.branchId ?? ctx.activeBranchId ?? null);
  }
  if (event.type === 'chat.permission_response') return answerRow(event, chatId);
  const seq = (entry as { seq?: unknown }).seq;
  if (typeof seq !== 'number' || seq < 0) return null;
  if (!isTranscriptEvent(event)) {
    return LOGGED_EVENT_TYPES.has(event.type as never) ? { kind: 'reach', chatId, seq } : null;
  }
  const { forSurfaceId: _route, nativeRef, branchId, ...bare } = entry as Record<string, unknown>;
  void _route;
  const { body, blob } = externalized(bare);
  const at = bare.createdAt;
  return {
    kind: 'event',
    chatId,
    seq,
    branch: typeof branchId === 'string' ? branchId : '',
    type: event.type,
    ts: typeof at === 'number' ? at : null,
    body,
    identity: identityOf(bare as unknown as WireEvent),
    ref: (nativeRef as NativeRef | undefined) ?? null,
    blob,
  };
}

function withoutRoute<E extends WireEvent>(event: E): E {
  const { forSurfaceId: _route, ...whole } = event as E & { forSurfaceId?: string };
  void _route;
  return whole as E;
}

function turnRow(event: WireEvent, chatId: string): Row {
  return { kind: 'turn', chatId, boundary: withoutRoute(event) as TurnBoundary };
}

function questionRow(request: PermissionRequest, chatId: string, branchId: string | null): Row {
  return { kind: 'question', chatId, request: withoutRoute(request), branchId };
}

function answerRow(response: PermissionResponse, chatId: string): Row {
  return { kind: 'answer', chatId, response: withoutRoute(response) };
}
