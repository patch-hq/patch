// spec/14 § Main chat panel — Hand-off rows. One collapsed row per voice
// hand-off, in the one tool-call box, where it was made: what was asked on one
// line and where it stands. Opened, it shows the request as sent and the chat's
// agent's answer, which is drawn here and nowhere else in the transcript.

import type { JSX } from 'react';
import { type VoiceHandoffView, handoffStateLabel, useNow } from '@patch/client';
import { Markdown } from './Markdown.js';
import { ToolDisclosure, boxTime, type ToolBoxState } from './ToolDisclosure.js';

function Direction({ from, to }: { from: string; to: string }): JSX.Element {
  return (
    <span className="ho-dir">
      {from} → {to}
    </span>
  );
}

/** The one-line sentence the row reads as: who asked, and what. */
function oneLine(text: string): string {
  const line = text.split('\n').find((l) => l.trim() !== '') ?? '';
  return line.trim();
}

export function VoiceHandoffRow({
  request,
  handoff,
  at,
}: {
  /** The request as the hand-off's own message holds it. */
  request: string;
  /** Where it stands; absent on a record from before hand-off state was kept. */
  handoff: VoiceHandoffView | undefined;
  /** When it was asked. */
  at: number | undefined;
}): JSX.Element {
  const now = useNow(handoff?.state === 'working');
  const state = handoffStateLabel(handoff, now);
  const text = handoff?.request ?? request;
  const who = handoff?.from ? `${handoff.from} asked the agent` : 'Asked the agent';
  const boxState: ToolBoxState =
    handoff?.state === 'failed'
      ? 'failed'
      : handoff?.state === 'waiting' || handoff?.state === 'working'
        ? 'working'
        : 'done';
  return (
    <div className="msg ho-msg" data-testid="voice-handoff-row">
      <ToolDisclosure
        testid="voice-handoff"
        variant="ho"
        state={boxState}
        summary={`${who}: ${oneLine(text)}`}
        source={state !== null ? `Hand-off · ${state}` : 'Hand-off'}
        time={boxTime(at)}
        attrs={handoff ? { 'data-state': handoff.state } : {}}
        detail={
          <div className="ho-body" data-testid="voice-handoff-body">
            <div className="ho-part">
              <Direction from="Voice" to="Agent" />
              <p>{text}</p>
            </div>
            {handoff?.state === 'answered' && handoff.answer !== undefined ? (
              <div className="ho-part" data-testid="voice-handoff-answer">
                <Direction from="Agent" to="Voice" />
                <Markdown content={handoff.answer} />
              </div>
            ) : null}
            {handoff?.state === 'failed' ? (
              <div className="ho-part" data-testid="voice-handoff-error">
                <Direction from="Agent" to="Voice" />
                <p>Failed: {handoff.error ?? 'no reason given'}</p>
              </div>
            ) : null}
          </div>
        }
      />
    </div>
  );
}
