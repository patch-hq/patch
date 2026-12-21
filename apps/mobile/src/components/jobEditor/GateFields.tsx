import React from 'react';
import { Text } from 'react-native';
import { setFields } from '@patch/client';
import { useTheme, space, textMin } from '../../lib/theme';
import {
  Chip,
  Field,
  Hint,
  Input,
  ScriptInput,
  SectionTitle,
  TimeoutInput,
  type SectionProps,
} from './fields';

/**
 * The gate (spec/08 § Gate): a command asked before each fire, which decides
 * whether the action runs at all. Beside Filter because it is the same kind of
 * thing, a precondition; it asks about the world, which is most useful on the
 * cron jobs Filter cannot help.
 */
export function GateFields({ draft, update }: SectionProps): React.ReactElement {
  const colors = useTheme();
  const { gate, action } = draft;
  const setGate = (fields: Record<string, unknown>): void =>
    update((d) => (d.gate ? { ...d, gate: setFields(d.gate, fields) } : d));
  return (
    <>
      <SectionTitle spaced>Gate · optional</SectionTitle>
      <Chip
        testID="job-gate-on"
        active={gate !== null}
        style={{ marginBottom: space.sm }}
        onPress={() =>
          update((d) => ({
            ...d,
            // The work's host and folder is almost always where the question belongs too.
            gate: d.gate
              ? null
              : {
                  hostId: action.type === 'message' ? '' : action.hostId,
                  folder: action.type === 'message' ? '' : action.folder,
                  command: '',
                },
          }))
        }
      >
        <Text style={{ color: gate ? colors.leaf : colors.ink2, fontSize: textMin }}>
          Ask a command first, and only run the action if it says to
        </Text>
      </Chip>
      {gate ? (
        <>
          <Field label="Gate host">
            <Input
              value={gate.hostId}
              onChangeText={(v) => setGate({ hostId: v })}
              autoCapitalize="none"
              testID="job-gate-daemon"
            />
          </Field>
          <Field label="Gate folder">
            <Input
              value={gate.folder}
              onChangeText={(v) => setGate({ folder: v })}
              autoCapitalize="none"
              testID="job-gate-folder"
            />
          </Field>
          <Field label="Gate command · run by `bash -lc` in the folder above">
            <ScriptInput
              value={gate.command}
              onChangeText={(v) => setGate({ command: v })}
              testID="job-gate-command"
            />
          </Field>
          <Field label="Gate timeout (ms) · empty means 60000">
            <TimeoutInput
              value={gate.timeoutMs}
              onChange={(ms) => setGate({ timeoutMs: ms })}
              testID="job-gate-timeout"
            />
          </Field>
          <Hint style={{ marginBottom: space.md }}>
            exit 0 runs the action. exit 1 holds it — and must print why on stdout, which becomes
            the run’s headline. Any other exit, no reason, or a timeout is a fault.
          </Hint>
        </>
      ) : null}
    </>
  );
}
