import type { JSX } from 'react';
import { permissionModesFor } from '@patch/wire';
import { Toggle } from '../../../components/Toggle.js';
import { PERMISSION_MODES } from '../../../lib/approvalModes.js';
import { permissionModeLabel } from '../../../lib/permissionModeLabel.js';
import { withAction } from './actionEdit.js';
import { Field, type SectionProps } from './Field.js';
import { AccountField } from './ModelFields.js';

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
      <Field label="Goal">
        <input
          value={action.goal ?? ''}
          placeholder="Optional"
          data-testid="job-spawn-goal"
          onChange={(e) => set({ goal: e.target.value || undefined })}
        />
      </Field>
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
