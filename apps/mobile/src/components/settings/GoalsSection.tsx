// Settings → Goals (spec/14 § `/settings` details — Goals): the judge model, the
// default judge for new goals, and optional extra guidance for the
// judge (full screen, in the same editor as the other prompts). Account-wide
// shared settings; every host applies them on its next judgement.

import React from 'react';
import { useRouter } from 'expo-router';
import { SettingsSection } from '../SettingsSection';
import { ModelChoice } from './ModelChoice';
import { promptSummary } from './AgentBehaviorSection';
import { writePreferences } from './PreferenceSections';
import { SettingsPage } from './SettingsPage';
import { Chips, SettingsButton, WithSettings } from './ui';
import { Row } from '../ui/Row';
import { GOAL_STRICTNESS_LABELS, GOAL_STRINGENCIES, strictnessFromSetting } from '@patch/wire';
import type { GoalStringency } from '@patch/wire';
import type { AccountPreferences } from '../../api/rest';

export function GoalsPage(): React.ReactElement {
  return (
    <SettingsPage title="Goals" testID="settings-page-goals">
      <WithSettings testID="goals">
        {(data) => <GoalControls preferences={data.preferences} />}
      </WithSettings>
    </SettingsPage>
  );
}

function GoalControls({ preferences }: { preferences: AccountPreferences }): React.ReactElement {
  const router = useRouter();
  return (
    <SettingsSection title="Goals" testID="settings-goals">
      <ModelChoice
        label="Judge model"
        testID="goal-model"
        value={preferences.goalModel}
        onSelect={(id) => writePreferences({ goalModel: id })}
      />
      <Row
        title="Default judge"
        stack
        subtitle={GOAL_STRICTNESS_LABELS[strictnessFromSetting(preferences.goalStringency)].label}
        subtitleTestID="goal-stringency-summary"
        right={
          <Chips<`${GoalStringency}`>
            options={GOAL_STRINGENCIES.map((n) => `${n}` as const)}
            selected={`${preferences.goalStringency}`}
            onSelect={(v) => writePreferences({ goalStringency: Number(v) as GoalStringency })}
            testIDPrefix="goal-stringency"
            labelPrefix="Stringency"
          />
        }
      />
      <Row
        title="Judge guidance"
        subtitle={promptSummary(preferences.goalGuidance)}
        subtitleTestID="goal-judge-summary"
        right={
          <SettingsButton
            testID="goal-judge-edit"
            label="Edit"
            variant="quiet"
            onPress={() =>
              router.push({ pathname: '/settings/layer', params: { layer: 'goal-judge' } })
            }
          />
        }
      />
    </SettingsSection>
  );
}
