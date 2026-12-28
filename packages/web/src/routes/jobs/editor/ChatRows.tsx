// "Chat": the chat's own settings: what it may do unasked, what it is told, and whether it is heard from.
// A job's goals and follow-up message are not drawn here; a job that has them keeps them.

import type { JSX } from 'react';
import { permissionModesFor } from '@patch/wire';
import { permissionModeLabel, withAction } from '@patch/client';
import { PERMISSION_MODES } from '../../../lib/approvalModes.js';
import { Select } from '../../../components/Select.js';
import { Row, SubHeading, ToggleRow, type SectionProps } from './Field.js';

/** Include request: the webhook's own request is added to the chat. */
export function ChatRows({ draft, update }: SectionProps): JSX.Element | null {
  const { action, trigger } = draft;
  if (action.type === 'script') return null;
  const hasPayload = trigger.type === 'webhook';
  const set = (fields: Record<string, unknown>): void => update((d) => withAction(d, fields));
  const include = hasPayload ? (
    <ToggleRow
      label="Include request"
      checked={action.includePayload !== false}
      testid="job-include-payload"
      onChange={(on) => set({ includePayload: on ? undefined : false })}
    />
  ) : null;
  if (action.type === 'message') {
    return include ? (
      <>
        <SubHeading>Chat</SubHeading>
        {include}
      </>
    ) : null;
  }
  const model = action.model ?? '';
  const modes = PERMISSION_MODES.filter(
    (m) => model === '' || permissionModesFor(model).includes(m),
  );
  return (
    <>
      <SubHeading>Chat</SubHeading>
      <Row label="Permissions">
        <Select
          value={action.permissionMode ?? 'auto'}
          aria-label="Permissions"
          data-testid="job-spawn-permission-mode"
          onChange={(e) => set({ permissionMode: e.target.value })}
        >
          {modes.map((m) => (
            <option key={m} value={m}>
              {permissionModeLabel(m)}
            </option>
          ))}
        </Select>
      </Row>
      {include}
      <ToggleRow
        label="Notify at end"
        checked={action.notifyOnComplete !== false}
        testid="job-spawn-notify-on-complete"
        onChange={(on) => set({ notifyOnComplete: on ? undefined : false })}
      />
      <ToggleRow
        label="Hide chat"
        checked={action.startHidden === true}
        testid="job-spawn-hidden"
        onChange={(on) => set({ startHidden: on ? true : undefined })}
      />
    </>
  );
}
