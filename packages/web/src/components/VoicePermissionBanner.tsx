// The request shown while a voice note or call is under way (spec/07 § Permission prompts during voice): the dock's
// card. Saying yes or no in a call answers only the host's own tools.

import { useEffect, useRef, type JSX } from 'react';
import {
  answerRequest,
  type Answerer,
  canAnswerAway,
  cardShown,
  useOpenRequests,
  type OpenRequest,
} from '@patch/client';
import { useVoiceStore } from '../stores/voiceStore.js';
import { RequestAnswers, RequestBody } from './decisions/RequestCard.js';

export function VoicePermissionBanner(): JSX.Element | null {
  const chatId = useVoiceStore((s) => s.call?.chatId ?? s.note?.chatId ?? '');
  // The oldest, so one that arrives waits behind the one being read.
  const request = useOpenRequests(chatId)[0];
  return request ? <Banner key={request.requestId} request={request} /> : null;
}

function Banner({ request }: { request: OpenRequest }): JSX.Element {
  // Only a call says the request aloud and takes a spoken yes; a note is not asked anything.
  const inCall = useVoiceStore((s) => s.call !== null);
  useEffect(() => cardShown(request.requestId), [request.requestId]);
  const answerer = useRef<Answerer | null>(null);
  answerer.current = {
    send: () => false,
    deny: () => void answerRequest(request, { allow: false }),
    hasContent: () => false,
  };
  return (
    <div
      className="voice-permission"
      data-testid="voice-permission"
      role="alertdialog"
      aria-label="voice permission request"
    >
      <RequestBody request={request} />
      {inCall && canAnswerAway(request) ? (
        <div className="vp-voicehint" data-testid="voice-permission-voicehint">
          say <strong>yes</strong> / <strong>no</strong>
        </div>
      ) : null}
      <RequestAnswers request={request} answerer={answerer} />
    </div>
  );
}
