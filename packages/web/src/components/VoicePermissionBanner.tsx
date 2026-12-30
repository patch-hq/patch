// The approval shown while a voice note or call is under way (spec/07 § Permission prompts during voice). Saying
// yes or no in a call answers an ordinary one, through the host; a sensitive action is answered only by its buttons.

import { useEffect, useState, type JSX } from 'react';
import { Check, X } from 'lucide-react';
import { requestCard } from '@patch/wire';
import {
  answerPermission,
  CardTexts,
  PAGE_ASKS_READ_MS,
  useAllShown,
  useChatStore,
  type PendingPermission,
  type PermissionAnswer,
} from '@patch/client';
import { useVoiceStore } from '../stores/voiceStore.js';
import { CardActions } from './CardActions.js';
import { RequestBody } from './RequestBody.js';
import { SensitiveCard } from './SensitiveCard.js';

export function VoicePermissionBanner(): JSX.Element | null {
  const chatId = useVoiceStore((s) => s.call?.chatId ?? s.note?.chatId ?? '');
  // The oldest, so one that arrives waits behind the one being read.
  const request = useChatStore((s) =>
    s.chats[chatId]?.pendingPermissions.find((p) => requestCard(p) !== 'question'),
  );
  return request ? <Banner key={request.requestId} chatId={chatId} request={request} /> : null;
}

function Banner({ chatId, request }: { chatId: string; request: PendingPermission }): JSX.Element {
  // Only a call says the request aloud and takes a spoken yes; a note is not asked anything.
  const inCall = useVoiceStore((s) => s.call !== null);
  const { allShown, onText } = useAllShown();
  // It can take the place of one just answered: a press already on its way was not meant for it.
  const [fresh, setFresh] = useState(true);
  useEffect(() => {
    const settled = setTimeout(() => setFresh(false), PAGE_ASKS_READ_MS);
    return () => clearTimeout(settled);
  }, []);
  const respond = (answer: PermissionAnswer): void =>
    void answerPermission(
      { chatId, requestId: request.requestId, what: request.sensitive?.title },
      answer,
    );

  return (
    <div
      className="voice-permission"
      data-testid="voice-permission"
      role="alertdialog"
      aria-label="voice permission request"
      inert={fresh}
    >
      {request.sensitive ? (
        <SensitiveCard card={request.sensitive} requestId={request.requestId} onAnswer={respond} />
      ) : (
        <>
          <CardTexts value={onText}>
            <RequestBody request={request} />
          </CardTexts>
          {inCall ? (
            <div className="vp-voicehint" data-testid="voice-permission-voicehint">
              say <strong>yes</strong> / <strong>no</strong>
            </div>
          ) : null}
          <CardActions>
            <button
              type="button"
              className="btn btn-lg"
              data-testid="voice-permission-deny"
              onClick={() => respond('deny')}
            >
              <X size={14} aria-hidden /> Deny
            </button>
            <button
              type="button"
              className="btn btn-lg btn-primary"
              data-testid="voice-permission-approve"
              disabled={!allShown}
              onClick={() => respond('approve')}
            >
              <Check size={14} aria-hidden /> Approve
            </button>
          </CardActions>
        </>
      )}
    </div>
  );
}
