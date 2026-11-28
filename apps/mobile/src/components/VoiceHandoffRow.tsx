// spec/15 § Chat detail — hand-off rows, following web (spec/14 § Main chat
// panel — Hand-off rows). One collapsed row per voice hand-off, where it was
// made: `Asked the agent` and its state, the request on the line below. A tap
// opens it to the request as sent and the chat's agent's answer, which is drawn
// here and nowhere else in the transcript.

import * as React from 'react';
import { Text, View } from 'react-native';
import { ArrowRight } from 'lucide-react-native';
import { ChatMarkdown } from './ChatMarkdown';
import { useNow } from './CallParts';
import { space, textMin, useTheme } from '../lib/theme';
import { ToolBox, boxTime } from './ToolBox';
import { handoffStateLabel } from '../lib/voiceHandoff';
import type { VoiceHandoffView } from '../stores/chatStore';

function Direction({ from, to }: { from: string; to: string }): React.ReactElement {
  const colors = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
      <Text style={{ fontSize: textMin, fontWeight: '600', color: colors.ink2 }}>{from}</Text>
      <ArrowRight size={12} color={colors.ink3} />
      <Text style={{ fontSize: textMin, fontWeight: '600', color: colors.ink2 }}>{to}</Text>
    </View>
  );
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
}): React.ReactElement {
  const colors = useTheme();
  const now = useNow(handoff?.state === 'working');
  const state = handoffStateLabel(handoff, now);
  const text = handoff?.request ?? request;
  const who = handoff?.from ? `${handoff.from} asked the agent` : 'Asked the agent';
  const line =
    text
      .split('\n')
      .find((l) => l.trim() !== '')
      ?.trim() ?? '';
  return (
    <ToolBox
      testID="voice-handoff"
      state={
        handoff?.state === 'failed'
          ? 'failed'
          : handoff?.state === 'waiting' || handoff?.state === 'working'
            ? 'working'
            : 'done'
      }
      summary={`${who}: ${line}`}
      source={state !== null ? `Hand-off · ${state}` : 'Hand-off'}
      time={boxTime(at)}
    >
      <View testID="voice-handoff-body" style={{ gap: space.sm }}>
        <View>
          <Direction from="Voice" to="Agent" />
          <Text style={{ fontSize: 16, color: colors.ink, marginTop: 3 }}>{text}</Text>
        </View>
        {handoff?.state === 'answered' && handoff.answer !== undefined ? (
          <View testID="voice-handoff-answer">
            <Direction from="Agent" to="Voice" />
            <ChatMarkdown content={handoff.answer} color={colors.ink} />
          </View>
        ) : null}
        {handoff?.state === 'failed' ? (
          <View testID="voice-handoff-error">
            <Direction from="Agent" to="Voice" />
            <Text style={{ fontSize: 16, color: colors.ink, marginTop: 3 }}>
              Failed: {handoff.error ?? 'no reason given'}
            </Text>
          </View>
        ) : null}
      </View>
    </ToolBox>
  );
}
