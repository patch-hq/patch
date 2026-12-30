// The check: a command asked before each run, with a button to try it and the answer under it.
// It shows where it runs only when that is not where the job's action does.

import React from 'react';
import { Text, View } from 'react-native';
import { gateElsewhere, withGateCommand, withGatePlace, type GateTestView } from '@patch/client';
import { fonts, radii, space, typography, useTheme } from '../../lib/theme';
import { CodeBox } from './CodeBox';
import { Field, SmallButton } from './fields';
import { FolderButton } from '../FolderButton';
import { useForm } from './formContext';

/** The words of the strip: a one-off that would not run now would wait, a repeating job would skip. */
export function stripTitle(view: GateTestView, once: boolean): string {
  return view.state === 'skip' && once ? 'Would wait' : view.title;
}

function Strip({ view, once }: { view: GateTestView; once: boolean }): React.ReactElement {
  const colors = useTheme();
  const dot =
    view.state === 'run' ? colors.leaf : view.state === 'broken' ? colors.red : colors.ink3;
  return (
    <View
      testID="job-gate-result"
      style={{
        flexDirection: 'row',
        gap: space.md,
        padding: space.md,
        backgroundColor: colors.bgSoft,
        borderTopWidth: 1,
        borderColor: colors.lineSoft,
      }}
    >
      <View
        style={{
          width: 10,
          height: 10,
          marginTop: 5,
          borderRadius: radii.pill,
          borderWidth: view.state === 'skip' ? 1 : 0,
          borderColor: dot,
          backgroundColor: view.state === 'skip' ? 'transparent' : dot,
        }}
      />
      <Text style={{ flex: 1, ...typography.meta, color: colors.ink2 }}>
        <Text style={{ fontFamily: fonts.bodyMedium, color: colors.ink }}>
          {stripTitle(view, once)}
        </Text>
        {view.text !== '' ? `  ${view.text}` : ''}
      </Text>
    </View>
  );
}

export function CheckBox(): React.ReactElement | null {
  const { draft, update, test } = useForm();
  const colors = useTheme();
  const { gate } = draft;
  if (gate === null) return null;
  const test_ = (
    <SmallButton label="Test check" onPress={test.run} busy={test.busy} testID="job-gate-test" />
  );
  return (
    <Field field="gate">
      <CodeBox
        label="Check"
        value={gate.command}
        onChange={(v) => update((d) => withGateCommand(d, v))}
        testID="job-gate-command"
        buttons={test_}
        expandedButtons={test_}
        above={
          gateElsewhere(draft) ? (
            <View style={{ padding: space.md }}>
              <Text style={{ ...typography.meta, color: colors.ink3, marginBottom: space.xs }}>
                Runs on
              </Text>
              <FolderButton
                hostId={gate.hostId}
                folder={gate.folder}
                testID="job-gate-place"
                onPick={(hostId, folder) => update((d) => withGatePlace(d, { hostId, folder }))}
              />
            </View>
          ) : null
        }
        below={test.view ? <Strip view={test.view} once={draft.oneOff} /> : null}
      />
    </Field>
  );
}
