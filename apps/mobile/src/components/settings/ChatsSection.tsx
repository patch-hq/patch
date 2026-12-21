// The phone's own rows on Settings → Chats: the account and models small one-shot jobs run on
// (spec/02 § Automatic AI jobs, spec/10 § Choosing an account), and how fast replies are read
// aloud, which belongs to this device.

import React from 'react';
import { accountsForBackend, BACKGROUND_ACCOUNT_AUTO, parseSmallJobModels } from '@patch/wire';
import { READ_RATES, useReadAloud } from '../../lib/readAloud';
import { Row } from '../ui/Row';
import { saveSettings } from '@patch/client';
import { useDraftField } from './rows/shared';
import { Chips, ErrorLine, Field, WithSettings } from './ui';

/**
 * The Claude account titles and status summaries run on (spec/10 § Choosing
 * an account): Automatic, the way a turn chooses, or one account by name —
 * the only way these calls reach an account with auto off.
 */
function AccountChoice({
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
        onSelect={(id) => void saveSettings('Account', { backgroundAccount: id })}
      />
    </Row>
  );
}

/** The models small one-shot jobs run on, set model first; committed like any field. */
function SmallJobModelsRow({ saved }: { saved: readonly string[] }): React.ReactElement {
  const field = useDraftField(
    saved.join(', '),
    (text) => {
      const parsed = parseSmallJobModels(text);
      return 'error' in parsed
        ? { ok: false, message: parsed.error }
        : { ok: true, value: parsed.models };
    },
    (models) => saveSettings('Models', { smallJobModels: models }),
  );
  return (
    <Row title="Models" testID="small-job-models" stack>
      <Field
        testID="small-job-models-input"
        accessibilityLabel="Models"
        value={field.draft}
        onChangeText={field.edit}
        onBlur={field.finish}
        onSubmitEditing={field.finish}
      />
      {field.error !== null ? (
        <ErrorLine testID="small-job-models-error" message={field.error} />
      ) : null}
    </Row>
  );
}

export function BackgroundAccount(): React.ReactElement {
  return (
    <WithSettings testID="background-account">
      {(data) => (
        <AccountChoice
          selected={data.preferences.backgroundAccount}
          accounts={accountsForBackend<{ id: string; label: string }>(
            data.shared?.secrets,
            'claude-code',
          )}
        />
      )}
    </WithSettings>
  );
}

export function SmallJobModels(): React.ReactElement {
  return (
    <WithSettings testID="small-job-models">
      {(data) => <SmallJobModelsRow saved={data.preferences.smallJobModels} />}
    </WithSettings>
  );
}

/** How fast replies are read aloud on this device (⋯ → Read aloud). */
export function ReadAloudSpeed(): React.ReactElement {
  const rate = useReadAloud((s) => s.rate);
  return (
    <Row title="Read aloud speed" testID="read-speed-row" stack>
      <Chips
        options={READ_RATES.map(String)}
        selected={String(rate)}
        labelOf={(o) => `${o}×`}
        testIDPrefix="read-speed"
        labelPrefix="Reading speed"
        onSelect={(o) => useReadAloud.getState().setRate(Number(o))}
      />
    </Row>
  );
}
