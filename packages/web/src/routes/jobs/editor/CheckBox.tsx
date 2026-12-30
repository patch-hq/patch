import type { JSX } from 'react';
import { gateElsewhere, withGateCommand, withGatePlace } from '@patch/client';
import { CommandCard } from './CommandCard.js';
import { HostFolderPicker } from '../../../components/HostFolderPicker.js';
import { useCheckTest } from './useCheckTest.js';
import type { SectionProps } from './Field.js';

/** The check a job asks before it runs: its command, Test check, and what the test said. */
export function CheckBox({
  draft,
  update,
  problems,
  reloadKey,
  canTest,
}: SectionProps & {
  reloadKey: string;
  /** Whether the check can be run as it is; when it cannot, what it lacks is shown on its field. */
  canTest(): boolean;
}): JSX.Element | null {
  const { gate } = draft;
  const test = useCheckTest(draft.base?.id ?? 'new', gate);
  if (gate === null) return null;
  const view = test.view;
  // A one-off that is told to skip waits and asks again; a repeating job skips the run.
  const title = view?.state === 'skip' && draft.oneOff ? 'Would wait' : view?.title;
  return (
    <CommandCard
      title="Check"
      name="gate"
      value={gate.command}
      onChange={(command) => update((d) => withGateCommand(d, command))}
      reloadKey={reloadKey}
      error={problems.gate}
      titleExtra={
        gateElsewhere(draft) ? (
          <HostFolderPicker
            hostId={gate.hostId}
            folder={gate.folder}
            onChange={(hostId, folder) => update((d) => withGatePlace(d, { hostId, folder }))}
            testid="job-gate-folder"
          />
        ) : null
      }
      bar={
        <button
          type="button"
          className="jf-tb"
          data-testid="job-gate-test"
          disabled={test.running}
          onClick={() => {
            if (canTest()) test.run();
          }}
        >
          {test.running ? 'Testing…' : 'Test check'}
        </button>
      }
    >
      {view ? (
        <div className="jf-result" data-testid="job-gate-result" data-state={view.state}>
          <span className={`jf-dot ${view.state}`} aria-hidden />
          <b>{title}</b>
          <span className="jf-result-text">{view.text}</span>
        </div>
      ) : null}
    </CommandCard>
  );
}
