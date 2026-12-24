import type { JSX } from 'react';
import { errorCopy, permissionModesFor, type PermissionMode } from '@patch/wire';
import {
  ApprovalIcon,
  PERMISSION_MODES,
  approvalDescription,
  approvalWord,
} from '../../lib/approvalModes.js';
import { useChatStore, usePendingSetting, changeNow } from '@patch/client';
import { CONFIRM_TIMEOUT_MS } from '@patch/wire/pending-confirm';
import { useUiStore } from '../../stores/uiStore.js';
import { PopupSelect } from '../PopupSelect.js';

/** The approval mode the chat's next turn will use, as the host resolved it; a pick made offline reads as picked until it is sent. */
export function PermissionControl({
  chatId,
  iconSize,
}: {
  chatId: string;
  iconSize: number;
}): JSX.Element {
  const pushError = useUiStore((s) => s.pushError);
  const chatMode = useChatStore((s) => s.chats[chatId]?.permissionMode);
  const pending = usePendingSetting<PermissionMode | undefined>({
    chatId,
    name: 'chat.settings',
    valueOf: (b: { permissionMode?: PermissionMode }) => b.permissionMode,
    settled: (value) => chatMode === value,
    timeoutMs: CONFIRM_TIMEOUT_MS,
    onFail: () => pushError(errorCopy.title('modeNotSwitched')),
  });
  const mode = pending.shown(chatMode);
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
      pending={pending.pending}
      onChange={(v) => {
        changeNow('chat.settings', { chatId, permissionMode: v as PermissionMode });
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
