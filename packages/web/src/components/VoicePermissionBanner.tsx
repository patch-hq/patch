// The approval shown while a voice note or call is under way (spec/07 § Permission prompts during voice). Saying
// yes or no in a call answers an ordinary one, through the host; a sensitive action is answered only by its buttons.

import type { JSX } from 'react';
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
  const { allShown, onText } = useAllShown();

  if (!permission || !inVoice) return null;

  const respond = (answer: PermissionAnswer): void => {
    answerPermission(permission, answer);
    clear(null);
  };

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
