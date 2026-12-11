// Settings → Chats: the AI jobs Patch runs on its own (spec/02 § Automatic AI
// jobs), each a switch because each spends tokens or money, and the account they
// run on. What each has used is on Usage. Shared settings (spec/01 § Settings),
// except the read-aloud speed, which belongs to this device.

import React from 'react';
import { Alert } from 'react-native';
import { SettingsSection } from '../SettingsSection';
import { SettingsPage } from './SettingsPage';
import { patchShared } from './sharedWrite';
import { Chips, Field, Muted, ToggleRow, ToggleSwitch, WithSettings } from './ui';
import { Row } from '../ui/Row';
import { READ_RATES, useReadAloud } from '../../lib/readAloud';
import {
  accountsForBackend,
  AUTO_JOB_LABEL,
  AUTO_JOB_SWITCHES,
  BACKGROUND_ACCOUNT_AUTO,
  DEFAULT_CLEANUP_PERIOD_DAYS,
  parseSmallJobModels,
} from '@patch/wire';

/** An hour of the day (0–23) that commits on blur; anything else is refused and the field reverts. */
function HourField({
  value,
  testID,
  label,
  onCommit,
}: {
  value: number;
  testID: string;
  label: string;
  onCommit: (next: number) => void;
}): React.ReactElement {
  const [draft, setDraft] = React.useState(String(value));
  React.useEffect(() => setDraft(String(value)), [value]);
  return (
    <Field
      testID={testID}
      accessibilityLabel={label}
      value={draft}
      onChangeText={setDraft}
      keyboardType="number-pad"
      style={{ width: 72, textAlign: 'center' }}
      onBlur={() => {
        const next = draft.trim();
        if (next === String(value)) return;
        if (!/^([01]?\d|2[0-3])$/.test(next)) {
          Alert.alert('Invalid hour', `${label} must be a whole hour from 0 to 23.`);
          setDraft(String(value));
          return;
        }
        onCommit(Number(next));
      }}
    />
  );
}

/**
 * The Claude account titles and status summaries run on (spec/10 § Choosing
 * an account): Automatic, the way a turn chooses, or one account by name —
 * the only way these calls reach an account with auto off.
 */
function BackgroundAccountRow({
  selected,
  accounts,
}: {
  /** Absent from an older server's settings, which reads as `auto` (the wire default). */
  selected: string | undefined;
  accounts: ReadonlyArray<{ id: string; label: string }>;
}): React.ReactElement {
  const current = selected ?? BACKGROUND_ACCOUNT_AUTO;
  const labels = new Map<string, string>([
    [BACKGROUND_ACCOUNT_AUTO, 'Automatic'],
    ...accounts.map((a): [string, string] => [a.id, a.label]),
  ]);
  // A setting naming an account this list no longer holds is shown as it is, never re-read as Automatic.
  if (!labels.has(current)) labels.set(current, `${current} (not held)`);
  return (
    <Row title="Account" testID="background-account" stack>
      <Chips
        options={[...labels.keys()]}
        selected={current}
        labelOf={(id) => labels.get(id) ?? id}
        testIDPrefix="background-account"
        labelPrefix="Account"
        onSelect={(id) => void patchShared('Account', { backgroundAccount: id })}
      />
    </Row>
  );
}

/** The models small one-shot jobs run on, set model first; commits on blur, a refused list reverts. */
function SmallJobModelsRow({ saved }: { saved: readonly string[] }): React.ReactElement {
  const text = saved.join(', ');
  const [draft, setDraft] = React.useState(text);
  React.useEffect(() => setDraft(text), [text]);
  return (
    <Row title="Models" testID="small-job-models" stack>
      <Field
        testID="small-job-models-input"
        accessibilityLabel="Models"
        value={draft}
        onChangeText={setDraft}
        onBlur={() => {
          if (draft.trim() === text) return;
          const parsed = parseSmallJobModels(draft);
          if ('error' in parsed) {
            Alert.alert('Invalid models', parsed.error);
            setDraft(text);
            return;
          }
          void patchShared('Models', { smallJobModels: parsed.models }).then((ok) => {
            if (!ok) setDraft(text);
          });
        }}
      />
    </Row>
  );
}

/** Days before old chats and stale agent worktrees are deleted; a whole number from 1, refused otherwise. */
function CleanupDaysField({ days }: { days: number }): React.ReactElement {
  const [draft, setDraft] = React.useState(days === 0 ? '' : String(days));
  React.useEffect(() => setDraft(days === 0 ? '' : String(days)), [days]);
  return (
    <Field
      testID="cleanup-period-days"
      accessibilityLabel="Cleanup period (days)"
      value={draft}
      editable={days !== 0}
      onChangeText={setDraft}
      keyboardType="number-pad"
      style={{ width: 72, textAlign: 'center' }}
      onBlur={() => {
        const n = Number(draft.trim());
        if (draft.trim() === String(days)) return;
        if (!Number.isInteger(n) || n < 1) {
          Alert.alert(
            'Invalid period',
            'Cleanup period must be a whole number of days, 1 or more.',
          );
          setDraft(String(days));
          return;
        }
        void patchShared('Cleanup period', { cleanupPeriodDays: n });
      }}
    />
  );
}

/** How fast replies are read aloud on this device (⋯ → Read aloud). */
function ReadAloudSection(): React.ReactElement {
  const rate = useReadAloud((s) => s.rate);
  return (
    <SettingsSection title="Read aloud" testID="settings-read-aloud">
      <Row title="Speed" testID="read-speed-row" stack>
        <Chips
          options={READ_RATES.map(String)}
          selected={String(rate)}
          labelOf={(o) => `${o}×`}
          testIDPrefix="read-speed"
          labelPrefix="Reading speed"
          onSelect={(o) => useReadAloud.getState().setRate(Number(o))}
        />
      </Row>
    </SettingsSection>
  );
}

export function ChatsPage(): React.ReactElement {
  return (
    <SettingsPage title="Chats" testID="settings-page-chats">
      <WithSettings testID="chats">
        {(data) => (
          <>
            <SettingsSection title="Automatic jobs" testID="settings-chats">
              {AUTO_JOB_SWITCHES.map((job) => (
                <ToggleRow
                  key={job}
                  label={AUTO_JOB_LABEL[job]}
                  testID={`auto-job-${job}`}
                  value={data.preferences.autoJobs[job]}
                  onChange={(next) =>
                    void patchShared(AUTO_JOB_LABEL[job], {
                      autoJobs: { ...data.preferences.autoJobs, [job]: next },
                    })
                  }
                />
              ))}
              <BackgroundAccountRow
                selected={data.preferences.backgroundAccount}
                accounts={accountsForBackend<{ id: string; label: string }>(
                  data.shared?.secrets,
                  'claude-code',
                )}
              />
              <SmallJobModelsRow saved={data.preferences.smallJobModels} />
            </SettingsSection>
            <SettingsSection title="Snooze wake times" testID="settings-snooze">
              <Row
                title="Morning"
                right={
                  <HourField
                    testID="snooze-morning-hour"
                    label="Snooze morning hour"
                    value={data.preferences.snoozeMorningHour}
                    onCommit={(h) =>
                      void patchShared('Snooze morning hour', { snoozeMorningHour: h })
                    }
                  />
                }
              />
              <Row
                title="Evening"
                right={
                  <HourField
                    testID="snooze-evening-hour"
                    label="Snooze evening hour"
                    value={data.preferences.snoozeEveningHour}
                    onCommit={(h) =>
                      void patchShared('Snooze evening hour', { snoozeEveningHour: h })
                    }
                  />
                }
              />
            </SettingsSection>
            <ReadAloudSection />
            <SettingsSection title="Cleanup" testID="settings-cleanup">
              <Row
                title="Delete old chats and worktrees after (days)"
                testID="cleanup-period"
                right={
                  <>
                    <CleanupDaysField days={data.preferences.cleanupPeriodDays} />
                    <Muted>Never</Muted>
                    <ToggleSwitch
                      testID="cleanup-never-toggle"
                      label="Never delete"
                      value={data.preferences.cleanupPeriodDays === 0}
                      onChange={(never) =>
                        void patchShared('Cleanup period', {
                          cleanupPeriodDays: never ? 0 : DEFAULT_CLEANUP_PERIOD_DAYS,
                        })
                      }
                    />
                  </>
                }
              />
            </SettingsSection>
          </>
        )}
      </WithSettings>
    </SettingsPage>
  );
}
