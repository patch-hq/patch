import type { JSX } from 'react';
import { Toggle } from '../../../components/Toggle.js';
import { NumberField, type SectionProps } from './Field.js';
import { HostFolderPicker } from './HostFolderPicker.js';
import { ScriptCommandEditor } from './ScriptCommandEditor.js';

const GATE_CONTRACT =
  'Exit 0 runs the job. Exit 1 holds it and must print why on stdout. Anything else is a fault.';

/** A command asked before each fire; the job only runs if it says to. */
export function MoreGate({
  draft,
  update,
  problems,
  reloadKey,
}: SectionProps & { reloadKey: string }): JSX.Element {
  const { gate, action } = draft;
  const set = (next: typeof gate): void => update((d) => ({ ...d, gate: next }));
  return (
    <div className="je-sub" data-testid="more-gate">
      <h3>Gate</h3>
      <Toggle
        checked={gate !== null}
        label="Check command"
        testid="job-gate-on"
        onChange={(on) =>
          set(
            on
              ? {
                  command: '',
                  // The work happens in the action's folder, so that is where the question belongs.
                  hostId: action.type === 'message' ? '' : action.hostId,
                  folder: action.type === 'message' ? '' : action.folder,
                }
              : null,
          )
        }
      />
      {gate ? (
        <>
          <HostFolderPicker
            hostId={gate.hostId}
            folder={gate.folder}
            onChange={(hostId, folder) => set({ ...gate, hostId, folder })}
            testid="job-gate-folder"
          />
          <ScriptCommandEditor
            value={gate.command}
            onChange={(command) => set({ ...gate, command })}
            reloadKey={reloadKey}
            name="gate"
            title={GATE_CONTRACT}
          />
          <NumberField
            label="Timeout (ms)"
            value={gate.timeoutMs}
            placeholder="60000"
            testid="job-gate-timeout"
            onChange={(n) => {
              const { timeoutMs: _drop, ...rest } = gate;
              set(n === null ? rest : { ...rest, timeoutMs: n });
            }}
          />
          {problems.gate ? <span className="je-error">{problems.gate}</span> : null}
        </>
      ) : null}
    </div>
  );
}
