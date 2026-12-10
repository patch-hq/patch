import type { ChatCallResponseEvent } from '@patch/wire';
import type { LiveCalls } from '../live-calls.js';
import type { FrameTable } from './table.js';

export interface CallFrameDeps {
  calls: Pick<LiveCalls, 'endFromSurface'>;
  /** The call orchestrator's side of a surface accepting or declining a call. */
  onCallResponse?: (surfaceId: string, event: ChatCallResponseEvent) => void;
}

export function callFrames(deps: CallFrameDeps): FrameTable {
  return {
    'voice.end_call_request': (event, conn) => deps.calls.endFromSurface(conn, event),
    'chat.call_response': (event, conn) => deps.onCallResponse?.(conn.surfaceId, event),
  };
}
