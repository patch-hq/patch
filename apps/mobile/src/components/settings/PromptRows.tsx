// The check-in and meeting controls that sit beside their prompts. The prompts
// themselves are PromptLink rows into Settings → Prompts.

import React from 'react';
import { ModelChoice } from './ModelChoice';
import { writePreferences } from './PreferenceSections';
import { Field, Muted } from './ui';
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
