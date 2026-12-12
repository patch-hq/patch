// Settings → Goals (spec/14 § `/settings` details — Goals): the judge model, the
// default judge for new goals, and the judge's prompts (links into Settings → Prompts). Account-wide
// shared settings; every host applies them on its next judgement.

import React from 'react';
import { SettingsSection } from '../SettingsSection';
import { ModelChoice } from './ModelChoice';
import { PromptLink } from './PromptLink';
import { writePreferences } from './PreferenceSections';
import { SettingsPage } from './SettingsPage';
import { Chips, WithSettings } from './ui';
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
      <PromptLink id="goal.judge.core" title="Judge instructions" />
      <PromptLink id="goal.judge.guidance" title="Extra guidance" emptyLabel="None" />
    </SettingsSection>
  );
}
