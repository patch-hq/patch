import type { SensitiveCard, WireEvent } from '../../src/index.js';

const C = 'c1';
const ev = (e: Record<string, unknown>): WireEvent => ({ chatId: C, ...e }) as WireEvent;

export const user = (
  seq: number,
  content = `u${seq}`,
  extra: Record<string, unknown> = {},
): WireEvent => ev({ type: 'chat.message', seq, role: 'user', content, ...extra });
export const reply = (
  seq: number,
  content = `a${seq}`,
  extra: Record<string, unknown> = {},
): WireEvent => ev({ type: 'chat.message', seq, role: 'assistant', content, ...extra });
export const delta = (messageSeq: number, text: string): WireEvent =>
  ev({ type: 'chat.message_delta', messageSeq, delta: text });
export const call = (
  seq: number,
  callId: string,
  tool = 'Bash',
  args: unknown = { command: 'ls' },
): WireEvent => ev({ type: 'chat.tool_call', seq, callId, tool, args });
export const result = (seq: number, callId: string, tool = 'Bash', isError = false): WireEvent =>
  ev({
    type: 'chat.tool_result',
    seq,
    callId,
    tool,
    result: 'ok',
    ...(isError ? { isError } : {}),
  });
export const failure = (
  seq: number | undefined,
  message: string,
  code = 'sdk_error',
  extra: Record<string, unknown> = {},
): WireEvent => ev({ type: 'chat.error', seq, error: { code, message }, ...extra });
export const state = (
  lastUpdated: number,
  chatStatus: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): WireEvent => ev({ type: 'chat.state', lastUpdated, chatStatus, ...extra });
export const queued = (localId: string, message: string): WireEvent =>
  ev({ type: 'chat.queued', localId, message, queueSeq: 0 });
export const dequeued = (localId: string, reason: 'running' | 'cancelled'): WireEvent =>
  ev({ type: 'chat.dequeued', localId, reason });
export const permission = (
  seq: number,
  requestId: string,
  tool = 'Bash',
  args: unknown = {},
  sensitive?: SensitiveCard,
): WireEvent =>
  ev({
    type: 'chat.permission_request',
    seq,
    requestId,
    request: { tool, description: 'd', args, ...(sensitive ? { sensitive } : {}) },
  });
export const answered = (requestId: string, approve = true): WireEvent =>
  ev({ type: 'chat.permission_response', requestId, approve });
export const stopped = (turnId: string): WireEvent =>
  ev({ type: 'chat.stopped', turnId, cause: 'stopped', stoppedBy: 'user' });
export const offline = (seq: number, hostName: string, from: number, to: number): WireEvent =>
  ev({
    type: 'chat.message',
    seq,
    role: 'system',
    content: '',
    hostOffline: { hostName, from, to },
    line: { type: 'host_offline', hostName, from, to },
  });
export const handoff = (seq: number, rowSeq: number, answerSeqs: number[]): WireEvent =>
  ev({
    type: 'chat.voice_handoff',
    seq,
    rowSeq,
    handoffId: 'h',
    request: 'r',
    state: 'answered',
    sentAt: 1,
    answerSeqs,
  });
