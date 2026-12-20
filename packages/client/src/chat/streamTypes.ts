import type { WireEventType } from '@patch/wire';

/** The events that make up a chat's transcript and status: batched, in order, and committed to the chat's store. */
export const CHAT_STREAM_TYPES = [
  'chat.spawned',
  'chat.message',
  'chat.input_ack',
  'chat.message_delta',
  'chat.tool_call',
  'chat.tool_result',
  'chat.provider_context',
  'chat.context',
  'chat.judge_ruling',
  'chat.note',
  'chat.permission_request',
  'chat.artifact',
  'chat.tool_run_summary',
  'chat.voice_handoff',
  'chat.state',
  'chat.stopped',
  'chat.running',
  'chat.queued',
  'chat.dequeued',
  'chat.queue_refused',
  'chat.branches',
  'chat.error',
] as const satisfies readonly WireEventType[];
