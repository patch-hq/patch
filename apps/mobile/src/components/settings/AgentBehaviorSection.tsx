// Settings → Agent (design/settings-redesign): how chats run.
//
//   Defaults — Model for new chats and the Permission mode new chats start in.
//   Questions — whether an unanswered question expires, and when.
//   Chats — what a turn does at a usage limit, Context notes.
//   Prompts — each is a link row into Settings → Prompts, where the one editor lives.
//
// Every row is a shared setting (spec/01 § Settings): written to the server,
// which sends it to every host, and settled on the server's answer.

import React from 'react';
import { Alert } from 'react-native';
import {
  QUESTION_EXPIRY_SECONDS_MAX,
  QUESTION_EXPIRY_SECONDS_MIN,
  CONTEXT_NOTES_LABELS,
  ContextNotesVerbosity,
  LIMIT_BEHAVIOUR_LABELS,
  LimitBehaviour,
  permissionModeOptionLabel,
  permissionModeStartNote,
  PROVIDERS,
  type PermissionMode,
} from '@patch/wire';
import type { AccountPreferences } from '../../api/rest';
import { permissionModeLabel } from '../../lib/labels';
import { OptionPicker } from '../OptionPicker';
import { SettingsSection } from '../SettingsSection';
import { ModelChoice } from './ModelChoice';
import { writePreferences } from './PreferenceSections';
import { PromptLink } from './PromptLink';
import { CheckInInterval } from './PromptRows';
import { SettingsPage } from './SettingsPage';
import { patchShared } from './sharedWrite';
import { Chips, Field, Muted, ToggleRow, WithSettings } from './ui';
import { Row } from '../ui/Row';

/** The modes spec/02 § Permission mode offers, in the order they are shown. */
const PERMISSION_MODES: readonly PermissionMode[] = [
  'auto',
  'default',
  'acceptEdits',
  'bypassPermissions',
  'plan',
];

export function AgentPage(): React.ReactElement {
  return (
    <SettingsPage title="Agent" testID="settings-page-agent">
      <WithSettings testID="agent-defaults">
        {(data) => (
          <>
            <SettingsSection title="Defaults" testID="settings-agent-defaults">
              <ModelChoice
                label="Model for new chats"
                testID="default-model"
                value={data.preferences.defaultModel}
                onSelect={(id) => writePreferences({ defaultModel: id })}
              />
              <PermissionDefaultRow value={data.preferences.permissionModeDefault} />
            </SettingsSection>
            <QuestionExpiry preferences={data.preferences} />
            <SettingsSection title="Chats" testID="settings-agent-chats">
              {/* spec/10 § Limits — what a turn does after it pauses on a
                  temporary limit. Out of credit and signed out always wait. */}
              <Row testID="limit-behaviour" title="When a turn hits a usage limit" stack>
                <Chips
                  options={LimitBehaviour.options}
                  selected={data.preferences.limitBehaviour}
                  labelOf={(b) => LIMIT_BEHAVIOUR_LABELS[b]}
                  testIDPrefix="limit-behaviour"
                  labelPrefix="When a turn hits a usage limit"
                  onSelect={(b) => writePreferences({ limitBehaviour: b })}
                />
              </Row>
              {/* How open a chat's provider context notes start (spec/02 §
                  Provider-level context). The per-turn <system-reminder> rows
                  stay collapsed regardless. */}
              <Row testID="provider-context-verbosity" title="Context notes" stack>
                <Chips
                  options={ContextNotesVerbosity.options}
                  selected={data.preferences.providerContextVerbosity}
                  labelOf={(v) => CONTEXT_NOTES_LABELS[v]}
                  testIDPrefix="provider-context-verbosity"
                  labelPrefix="Context notes"
                  onSelect={(v) => writePreferences({ providerContextVerbosity: v })}
                />
              </Row>
            </SettingsSection>
            <SettingsSection title="Background tasks" testID="settings-background-tasks">
              <CheckInInterval preferences={data.preferences} />
              <PromptLink id="agent.watch-check-in" title="Check-in message" />
            </SettingsSection>
            <SettingsSection title="Jobs" testID="settings-jobs">
              <PromptLink id="job.autonomy" title="How jobs work on their own" />
            </SettingsSection>
            <SettingsSection title="Link summaries" testID="settings-link-summary">
              <PromptLink id="oneshot.link-summary.instruction" title="Summarise prompt" />
            </SettingsSection>
          </>
        )}
      </WithSettings>
    </SettingsPage>
  );
}

/**
 * The mode new chats start in (spec/02 § Permission mode), named by what it does. A change never reaches back into a chat already running.
 */
function PermissionDefaultRow({ value }: { value: PermissionMode }): React.ReactElement {
  return (
    <Row
      testID="permission-row"
      title="Permission mode"
      subtitle={permissionModeStartNote(value) ?? undefined}
      right={
        <OptionPicker
          testID="permission-default"
          selectedId={value}
          selectedLabel={permissionModeLabel(value)}
          options={PERMISSION_MODES.map((m) => ({
            id: m,
            label: permissionModeOptionLabel(
              m,
              PROVIDERS.map((p) => p.id),
            ),
          }))}
          onSelect={(m) =>
            void patchShared('Permission mode', { permissionModeDefault: m as PermissionMode })
          }
          emptyText="No modes"
        />
      }
    />
  );
}

/** Whether an unanswered question expires, and its window (spec/02 § Questions are not approvals). */
function QuestionExpiry({ preferences }: { preferences: AccountPreferences }): React.ReactElement {
  const seconds = preferences.questionExpirySeconds;
  const [draft, setDraft] = React.useState(String(seconds));
  React.useEffect(() => setDraft(String(seconds)), [seconds]);
  const commit = (): void => {
    const n = Number(draft.trim());
    if (
      draft.trim() === '' ||
      !Number.isInteger(n) ||
      n < QUESTION_EXPIRY_SECONDS_MIN ||
      n > QUESTION_EXPIRY_SECONDS_MAX
    ) {
      Alert.alert(
        'Invalid value',
        `Question timeout must be between ${QUESTION_EXPIRY_SECONDS_MIN} and ${QUESTION_EXPIRY_SECONDS_MAX} seconds.`,
      );
      setDraft(String(seconds));
      return;
    }
    if (n === seconds) return;
    void patchShared('Question timeout', { questionExpirySeconds: n }).then((ok) => {
      if (!ok) setDraft(String(seconds));
    });
  };
  return (
    <SettingsSection title="Questions" testID="question-expiry">
      <ToggleRow
        label="Expire unanswered questions"
        testID="question-expiry-toggle"
        value={preferences.questionExpiry}
        onChange={(next) => void patchShared('Question expiry', { questionExpiry: next })}
      />
      <Row
        title="Expire after"
        right={
          <>
            <Field
              testID="question-expiry-seconds"
              accessibilityLabel="Question timeout in seconds"
              keyboardType="number-pad"
              value={draft}
              onChangeText={setDraft}
              onBlur={commit}
              onSubmitEditing={commit}
              style={{ width: 76, textAlign: 'right' }}
            />
            <Muted>s</Muted>
          </>
        }
      />
      <PromptLink id="agent.question-expired" title="When a question times out" />
    </SettingsSection>
  );
}
