// RemoteCallBanner — "call in progress on <device>" with a Switch here button
// (spec/07 § A call can move between devices). Shown on every surface that is
// not itself on a call while another surface holds one; Switch here asks the
// host to end the call there and opens it on this surface.

import type { JSX } from 'react';
import { Phone } from 'lucide-react';
import type { CallRecord } from '@patch/wire/call-model';
import { remoteCallsOf, useVoiceStore } from '../stores/voiceStore.js';
import { mySurfaceId } from '../lib/callSurface.js';
import { endRemoteCall, switchCallHere } from '../lib/voiceController.js';
import { useCallChatName } from '../lib/useCallChatName.js';

const DEVICE_LABEL: Record<string, string> = {
  mobile: 'your phone',
  'voice-app': 'Patch Voice',
  web: 'another browser',
  desktop: 'another computer',
};

/** What the strip says of the call: a paused call or one whose line is lost is not simply in progress. */
export function callStateLabel(r: Pick<CallRecord, 'state'>): string {
  if (r.state === 'paused') return 'Call paused';
  if (r.state === 'lost') return 'Call lost contact';
  return 'Call in progress';
}

export function RemoteCallBanner(): JSX.Element | null {
  const own = useVoiceStore((s) => s.call);
  const calls = useVoiceStore((s) => s.calls);
  const remote = remoteCallsOf(calls, mySurfaceId())[0] ?? null;
  const chatName = useCallChatName(remote?.chatId ?? null);
  if (own || !remote) return null;
  return (
    <div className="remote-call" data-testid="remote-call" role="status">
      <Phone size={14} aria-hidden />
      <span className="rc-text">
        {callStateLabel(remote)} on {DEVICE_LABEL[remote.surfaceKind ?? ''] ?? 'another device'}
        {chatName === null ? '' : ` · ${chatName}`}
      </span>
      <button
        type="button"
        className="rc-switch"
        data-testid="remote-call-switch"
        onClick={() => void switchCallHere(remote.chatId)}
      >
        Switch here
      </button>
      <button
        type="button"
        className="rc-end"
        data-testid="remote-call-end"
        onClick={() => endRemoteCall(remote.callId)}
      >
        End call
      </button>
    </div>
  );
}
