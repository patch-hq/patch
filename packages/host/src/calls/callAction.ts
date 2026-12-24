// What an agent asks of a call that may be run by another host (spec/07 § Switching a call's chat):
// done here when this host runs it, else by the host the server finds.

import type { PatchCallActionEvent } from '@patch/wire';
import type { ChatVoice } from '../audio/chatVoice.js';
import type { AudioServerHandle, ClipOutcome } from '../audio/server.js';

export type CallAction = PatchCallActionEvent['action'];

export interface CallActionDeps {
  chatVoice: Pick<ChatVoice, 'endCall'>;
  audioServer: () => AudioServerHandle | undefined;
}

export type CallActionOutcome = ClipOutcome | 'ended' | 'said';

/** Act on the call this host runs; `no_call` when it runs none on the chat. */
export async function runCallAction(
  { targetChatId, action }: Pick<PatchCallActionEvent, 'targetChatId' | 'action'>,
  d: CallActionDeps,
): Promise<CallActionOutcome> {
  switch (action.kind) {
    case 'end':
      return (await d.chatVoice.endCall(targetChatId, action.goodbye)) ? 'ended' : 'no_call';
    case 'play':
      return (
        (await d.audioServer()?.playClip(targetChatId, clipFromBase64(action.pcm24))) ?? 'no_call'
      );
    case 'say':
      return d.audioServer()?.interruptOpenCall(action.text) === true ? 'said' : 'no_call';
  }
}

export function clipToBase64(pcm: Int16Array): string {
  return Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString('base64');
}

function clipFromBase64(data: string): Int16Array {
  const bytes = Buffer.from(data, 'base64');
  // Copied: a pooled buffer may start at an odd offset, which a 16-bit view cannot.
  const pcm = new Int16Array(Math.floor(bytes.length / 2));
  bytes.copy(Buffer.from(pcm.buffer), 0, 0, pcm.byteLength);
  return pcm;
}
