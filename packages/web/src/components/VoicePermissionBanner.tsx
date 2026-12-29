// The approval shown while a voice note or call is under way (spec/07 § Permission prompts during voice). Saying
// yes or no in a call answers an ordinary one, through the host; a sensitive action is answered only by its buttons.

import { useCallback, useEffect, type JSX } from 'react';
import { Check, X } from 'lucide-react';
import { answerPermission, CardTexts, useAllShown, type PermissionAnswer } from '@patch/client';
import { useVoiceStore } from '../stores/voiceStore.js';
import { CardActions } from './CardActions.js';
import { RequestBody } from './RequestBody.js';
import { SensitiveCard } from './SensitiveCard.js';

export function VoicePermissionBanner(): JSX.Element | null {
  const permission = useVoiceStore((s) => s.permission);
  const inVoice = useVoiceStore((s) => s.note !== null || s.call !== null);
  // Only a call says the request aloud and takes a spoken yes; a note is not asked anything.
  const inCall = useVoiceStore((s) => s.call !== null);
  const clear = useVoiceStore((s) => s.setPermission);
  const respond = useCallback(
    (answer: PermissionAnswer): void => {
      if (!permission) return;
      answerPermission(permission, answer);
      clear(null);
    },
    [permission, clear],
  );

  const { allShown, onText } = useAllShown();

  // Y and N do what saying yes and no does.
  useEffect(() => {
    if (!permission || !inVoice || permission.sensitive) return;
    function onKey(e: KeyboardEvent): void {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      const answer = { y: 'approve', n: 'deny' }[e.key.toLowerCase()] as
        | PermissionAnswer
        | undefined;
      if (!answer || (answer === 'approve' && !allShown)) return;
      e.preventDefault();
      respond(answer);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [permission, inVoice, respond, allShown]);

  if (!permission || !inVoice) return null;

  return (
    <div
      className="voice-permission"
      data-testid="voice-permission"
      role="alertdialog"
      aria-label="voice permission request"
    >
      {permission.sensitive ? (
        <SensitiveCard card={permission.sensitive} onAnswer={respond} />
      ) : (
        <>
          <CardTexts value={onText}>
            <RequestBody request={permission.request} />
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
