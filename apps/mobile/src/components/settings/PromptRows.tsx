// The prompt rows every Settings page uses, and the check-in and meeting
// controls that sit beside their prompts. Every prompt lives on the page for
// the feature it drives (spec/14 § `/settings` details).

import React from 'react';
import { useRouter } from 'expo-router';
import { LAYER_TITLE, promptSummary, TEXT_PROMPTS, type Layer } from './AgentBehaviorSection';
import { ModelChoice } from './ModelChoice';
import { writePreferences } from './PreferenceSections';
import { Field, Muted, SettingsButton } from './ui';
import { Row } from '../ui/Row';
import type { AccountPreferences } from '../../api/rest';

export function CheckInInterval({
  preferences,
}: {
  preferences: AccountPreferences;
}): React.ReactElement {
  const [minutes, setMinutes] = React.useState(String(preferences.watchCheckInMinutes));
  React.useEffect(
    () => setMinutes(String(preferences.watchCheckInMinutes)),
    [preferences.watchCheckInMinutes],
  );
  return (
    <Row
      title="Check in every"
      right={
        <>
          <Field
            testID="watch-check-in-minutes"
            accessibilityLabel="Minutes between background task check-ins"
            value={minutes}
            onChangeText={setMinutes}
            keyboardType="number-pad"
            style={{ width: 56, textAlign: 'center' }}
            onBlur={() => {
              const next = Number(minutes.trim());
              if (!Number.isInteger(next) || next < 1) {
                setMinutes(String(preferences.watchCheckInMinutes));
                return;
              }
              if (next !== preferences.watchCheckInMinutes)
                writePreferences({ watchCheckInMinutes: next });
            }}
          />
          <Muted>minutes</Muted>
        </>
      }
    />
  );
}

/** One prompt: its title, a one-line preview of the text in force, and Edit (full screen). */
function PromptLink({ layer, text }: { layer: Layer; text: string }): React.ReactElement {
  const router = useRouter();
  return (
    <Row
      title={LAYER_TITLE[layer]}
      subtitle={promptSummary(text)}
      subtitleTestID={`prompt-${layer}-shown`}
      right={
        <SettingsButton
          testID={`prompt-${layer}-edit`}
          label="Edit"
          variant="quiet"
          onPress={() => router.push({ pathname: '/settings/layer', params: { layer } })}
        />
      }
    />
  );
}

/** A plain-text prompt's row. */
export function TextPromptLink({
  layer,
  preferences,
}: {
  layer: keyof typeof TEXT_PROMPTS;
  preferences: AccountPreferences;
}): React.ReactElement {
  return <PromptLink layer={layer} text={preferences[TEXT_PROMPTS[layer].key]} />;
}

/** The meeting models and how often the notes are refreshed, saved on blur like the other fields. */
export function MeetingControls({
  preferences,
}: {
  preferences: AccountPreferences;
}): React.ReactElement {
  return (
    <>
      <ModelChoice
        label="Analysis"
        testID="meeting-analysis-model"
        value={preferences.meetingAnalysisModel}
        onSelect={(id) => writePreferences({ meetingAnalysisModel: id })}
      />
      <ModelChoice
        label="Clean-up"
        testID="meeting-cleanup-model"
        value={preferences.meetingCleanupModel}
        onSelect={(id) => writePreferences({ meetingCleanupModel: id })}
      />
      <ModelChoice
        label="Research"
        testID="meeting-research-model"
        value={preferences.meetingResearchModel}
        onSelect={(id) => writePreferences({ meetingResearchModel: id })}
      />
      <SecondsRow
        title="Update notes every"
        testID="meeting-analyse-seconds"
        accessibilityLabel="Seconds between meeting analysis passes at Normal speed"
        value={preferences.meetingAnalyseSeconds}
        min={5}
        max={300}
        onCommit={(next) => writePreferences({ meetingAnalyseSeconds: next })}
      />
      <SecondsRow
        title="Research at most every"
        testID="meeting-research-seconds"
        accessibilityLabel="Least seconds between meeting research passes"
        value={preferences.meetingResearchSeconds}
        min={15}
        max={900}
        onCommit={(next) => writePreferences({ meetingResearchSeconds: next })}
      />
    </>
  );
}

/** A whole-seconds field in a range; an out-of-range entry snaps back to the saved value. */
function SecondsRow({
  title,
  testID,
  accessibilityLabel,
  value,
  min,
  max,
  onCommit,
}: {
  title: string;
  testID: string;
  accessibilityLabel: string;
  value: number;
  min: number;
  max: number;
  onCommit: (next: number) => void;
}): React.ReactElement {
  const [text, setText] = React.useState(String(value));
  React.useEffect(() => setText(String(value)), [value]);
  return (
    <Row
      title={title}
      right={
        <>
          <Field
            testID={testID}
            accessibilityLabel={accessibilityLabel}
            value={text}
            onChangeText={setText}
            keyboardType="number-pad"
            style={{ width: 56, textAlign: 'center' }}
            onBlur={() => {
              const next = Number(text.trim());
              if (!Number.isInteger(next) || next < min || next > max) {
                setText(String(value));
                return;
              }
              if (next !== value) onCommit(next);
            }}
          />
          <Muted>seconds</Muted>
        </>
      }
    />
  );
}
