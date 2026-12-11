import { useState, type JSX } from 'react';
import {
  goalEditorFrom,
  goalEditorInput,
  goalEditorIsBlank,
  goalEditorProblems,
  goalEditorReduce,
  permissionModesFor,
  strictnessFromSetting,
  type GoalEditorAction,
  type GoalSetInput,
} from '@patch/wire';
import { GoalEditor } from '../../../components/goal/GoalEditor.js';
import { uuidV4 } from '../../../lib/deviceId.js';
import { usePreferencesStore } from '../../../stores/preferencesStore.js';
import { Toggle } from '../../../components/Toggle.js';
import { PERMISSION_MODES } from '../../../lib/approvalModes.js';
import { permissionModeLabel } from '../../../lib/permissionModeLabel.js';
import { withAction } from './actionEdit.js';
import { Field, type SectionProps } from './Field.js';
import { AccountField } from './ModelFields.js';

/**
 * The goals a fire sets on its new chat. The editor's own state lives here; the draft holds what
 * it says. An editor that does not yet make a valid set is handed to the draft as it stands, so the
 * draft's own check refuses the save and says why.
 */
function GoalsField({
  goals,
  set,
  error,
}: {
  goals: GoalSetInput | undefined;
  set: (fields: Record<string, unknown>) => void;
  error: string | undefined;
}): JSX.Element {
  const stringency = usePreferencesStore((s) => s.preferences.goalStringency);
  const [state, setState] = useState(() =>
    goalEditorFrom(goals ?? null, { id: uuidV4(), strictness: strictnessFromSetting(stringency) }),
  );
  const dispatch = (action: GoalEditorAction): void => {
    const next = goalEditorReduce(state, action);
    setState(next);
    if (goalEditorIsBlank(next)) set({ goals: undefined });
    else set({ goals: goalEditorProblems(next).length === 0 ? goalEditorInput(next) : next });
  };
  return (
    <Field label="Goals" group error={error}>
      <div data-testid="job-spawn-goal">
        <GoalEditor state={state} dispatch={dispatch} />
      </div>
    </Field>
  );
}

/** The chat's own settings: how it runs, who pays, what it is told, and whether it is heard from. */
export function MoreChat({ draft, update, problems }: SectionProps): JSX.Element | null {
  const { action, trigger } = draft;
  if (action.type === 'script') return null;
  const hasPayload = trigger.type === 'webhook' || trigger.type === 'tap';
  const set = (fields: Record<string, unknown>): void => update((d) => withAction(d, fields));
  const payload = (
    <Toggle
      checked={action.includePayload !== false}
      label="Include trigger payload"
      testid="job-include-payload"
      onChange={(on) => set({ includePayload: on ? undefined : false })}
    />
  );
  if (action.type === 'message') return hasPayload ? <div className="je-sub">{payload}</div> : null;

  const model = action.model ?? '';
  const modes = PERMISSION_MODES.filter(
    (m) => model === '' || permissionModesFor(model).includes(m),
  );
  const loop = action.loop;
  const setLoop = (every: string, message: string): void =>
    set({ loop: every === '' && message === '' ? undefined : { every, message } });
  return (
    <div className="je-sub" data-testid="more-chat">
      <h3>Chat</h3>
      <Field label="Permission mode">
        <select
          value={action.permissionMode ?? 'auto'}
          data-testid="job-spawn-permission-mode"
          onChange={(e) => set({ permissionMode: e.target.value })}
        >
          {modes.map((m) => (
            <option key={m} value={m}>
              {permissionModeLabel(m)}
            </option>
          ))}
        </select>
      </Field>
      <AccountField
        hostId={action.hostId}
        model={model}
        value={action.preferredAccountId ?? ''}
        onChange={(id) => set({ preferredAccountId: id || undefined })}
      />
      <GoalsField goals={action.goals} set={set} error={problems.goals} />
      <div className="je-row">
        <Field label="Loop interval" error={problems.loop}>
          <input
            value={loop?.every ?? ''}
            placeholder="e.g. 10m"
            data-testid="job-spawn-loop-every"
            onChange={(e) => setLoop(e.target.value, loop?.message ?? '')}
          />
        </Field>
        <Field label="Loop prompt">
          <input
            value={loop?.message ?? ''}
            data-testid="job-spawn-loop-message"
            onChange={(e) => setLoop(loop?.every ?? '', e.target.value)}
          />
        </Field>
      </div>
      {hasPayload ? payload : null}
      <Toggle
        checked={action.notifyOnComplete !== false}
        label="Notify on finish"
        testid="job-spawn-notify-on-complete"
        onChange={(on) => set({ notifyOnComplete: on ? undefined : false })}
      />
      <Toggle
        checked={action.startHidden === true}
        label="Hide chat"
        testid="job-spawn-hidden"
        onChange={(on) => set({ startHidden: on ? true : undefined })}
      />
    </div>
  );
}
