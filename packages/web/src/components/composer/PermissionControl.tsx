import type { JSX } from 'react';
import { permissionModesFor, type PermissionMode } from '@patch/wire';
import { getActiveWs } from '../../api/ws.js';
import {
  ApprovalIcon,
  PERMISSION_MODES,
  approvalDescription,
  approvalWord,
} from '../../lib/approvalModes.js';
import { useChatStore } from '../../stores/chatStore.js';
import { usePresenceStore } from '../../stores/presenceStore.js';
import { PopupSelect } from '../PopupSelect.js';

/** The approval mode the chat's next turn will use, as the host resolved it. Disabled offline: `getActiveWs()` is null then. */
export function PermissionControl({
  chatId,
  iconSize,
}: {
  chatId: string;
  iconSize: number;
}): JSX.Element {
  const offline = usePresenceStore((s) => s.connection) !== 'connected';
  const mode = useChatStore((s) => s.chats[chatId]?.permissionMode);
  const model = useChatStore((s) => s.chats[chatId]?.model);
  // `auto` silently becomes `default` on a model that can't run it, so only offer what the model honours (plus the current mode).
  const offered = model == null ? PERMISSION_MODES : permissionModesFor(model);
  return (
    <PopupSelect
      testId="permission-mode"
      ariaLabel="Approval mode"
      title={mode === undefined ? 'Approval mode' : `Approval: ${approvalWord(mode)}`}
      icon={<ApprovalIcon mode={mode} size={iconSize} />}
      triggerLabel={mode === undefined ? 'Approval' : approvalWord(mode)}
      danger={mode === 'bypassPermissions'}
      value={mode ?? ''}
      disabled={offline}
      onChange={(v) => {
        getActiveWs()?.send({ type: 'chat.settings', chatId, permissionMode: v as PermissionMode });
      }}
      options={[
        ...(mode === undefined
          ? [{ value: '', label: 'Approval mode', hidden: true, disabled: true }]
          : []),
        ...PERMISSION_MODES.filter((m) => offered.includes(m) || m === mode).map((m) => {
          const description = offered.includes(m) ? approvalDescription(m) : 'Not on this model';
          return {
            value: m,
            label: approvalWord(m),
            ...(description !== undefined ? { description } : {}),
            danger: m === 'bypassPermissions',
          };
        }),
      ]}
    />
  );
}
