import React from 'react';
import { useRouter, type Href } from 'expo-router';
import {
  errorCopy,
  harnessForModel,
  isReservedSpecialThread,
  modelSupportsEffort,
  providerDescriptor,
  providerForModel,
  type EffortLevel,
  type PermissionMode,
} from '@patch/wire';
import { getWs } from '../../api/ws';
import { draftLinkedChat, linkedChatError } from '../../lib/linkedChat';
import {
  offeredPermissionModes,
  PERMISSION_MODE_ORDER,
  permissionModeLabel,
} from '../../lib/permissionModes';
import type { ChatRow } from '../../stores/types';
import { useUiStore } from '../../stores/uiStore';

/** How long a model, effort or send waits on the host before saying it did not happen. */
export const MODEL_CONFIRM_TIMEOUT_MS = 8000;

export const EFFORT_LEVELS: readonly EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];
export const EFFORT_LABELS: Record<EffortLevel, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};

/** The standing settings a new chat starts with, owned by the new-chat screen. */
export interface NewChatSetup {
  hostId: string | null;
  /** The model the chat will run on (explicit pick, else the host's own). */
  model: string | null;
  onModel(modelId: string): void;
  /** The mode in force, or null while the host's default is unreported. */
  mode: PermissionMode | null;
  onMode(mode: PermissionMode): void;
  effort: EffortLevel | null;
  onEffort(effort: EffortLevel | null): void;
  /** The shared account the chat starts on; null is "By strategy". */
  accountId: string | null;
  onAccount(accountId: string | null): void;
}

/**
 * Model, permission mode, effort and account for the next turn. In a chat each
 * pick is a socket request whose confirmation is the host's `chat.state`; until
 * it lands the pick reads dimmed, and a host that never answers is reported.
 * With `setup` (new chat) the picks go to the screen that owns them.
 */
export function useChatSettings({
  chatId,
  row,
  setup,
}: {
  chatId: string;
  row: ChatRow | undefined;
  setup: NewChatSetup | undefined;
}) {
  const router = useRouter();
  const chatModel = setup ? setup.model : (row?.model ?? null);
  const permissionMode = setup ? (setup.mode ?? undefined) : row?.permissionMode;

  const [pendingModel, setPendingModel] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (pendingModel !== null && chatModel === pendingModel) setPendingModel(null);
  }, [pendingModel, chatModel]);
  React.useEffect(() => {
    if (pendingModel === null) return;
    const t = setTimeout(() => {
      setPendingModel(null);
      useUiStore.getState().pushError(errorCopy.title('modelNotSwitched'));
    }, MODEL_CONFIRM_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [pendingModel, chatModel]);

  /** A chat keeps one provider: another provider's model starts a linked chat (spec/04 § Provider switches). */
  function startLinkedChat(modelId: string): void {
    draftLinkedChat(chatId, modelId).then(
      (route) => router.push(route as Href),
      (err: unknown) =>
        useUiStore
          .getState()
          .pushError(errorCopy.title('linkedChatFailed'), { detail: linkedChatError(err) }),
    );
  }

  const chooseModel = (modelId: string): void => {
    if (setup) {
      setup.onModel(modelId);
      return;
    }
    if (modelId === (pendingModel ?? chatModel)) return;
    const crossProvider =
      chatModel !== null && harnessForModel(modelId) !== harnessForModel(chatModel);
    if (crossProvider && !isReservedSpecialThread(chatId)) {
      startLinkedChat(modelId);
      return;
    }
    setPendingModel(modelId);
    getWs().send({ type: 'chat.model_request', chatId, model: modelId });
  };

  const chatEffort = setup ? setup.effort : (row?.effort ?? null);
  const [pendingEffort, setPendingEffort] = React.useState<{ value: EffortLevel | null } | null>(
    null,
  );
  React.useEffect(() => {
    if (pendingEffort !== null && chatEffort === pendingEffort.value) setPendingEffort(null);
  }, [pendingEffort, chatEffort]);
  React.useEffect(() => {
    if (pendingEffort === null) return;
    const t = setTimeout(() => {
      setPendingEffort(null);
      useUiStore.getState().pushError(errorCopy.title('effortNotSwitched'));
    }, MODEL_CONFIRM_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [pendingEffort]);
  const effortShown = pendingEffort !== null ? pendingEffort.value : chatEffort;

  const offeredModes = offeredPermissionModes(chatModel);
  const accountBackend = providerDescriptor(providerForModel(chatModel)).backendId;

  return {
    chatModel,
    pendingModel,
    chooseModel,
    permissionMode,
    bypass: permissionMode === 'bypassPermissions',
    modeItems: PERMISSION_MODE_ORDER.map((m) => ({
      id: m,
      label: permissionModeLabel(m),
      testID: `permission-mode-option-${m}`,
      disabled: !offeredModes.includes(m),
      selected: m === permissionMode,
      destructive: m === 'bypassPermissions',
    })),
    onModeSelect(id: string): void {
      if (id === permissionMode) return;
      if (setup) setup.onMode(id as PermissionMode);
      else getWs().send({ type: 'chat.settings', chatId, permissionMode: id as PermissionMode });
    },
    showEffort: chatModel !== null && modelSupportsEffort(chatModel),
    effortShown,
    effortPending: pendingEffort !== null,
    effortItems: [
      {
        id: 'default',
        label: 'Let the model decide',
        testID: 'effort-option-default',
        selected: effortShown === null,
      },
      ...EFFORT_LEVELS.map((l) => ({
        id: l,
        label: EFFORT_LABELS[l],
        testID: `effort-option-${l}`,
        selected: effortShown === l,
      })),
    ],
    onEffortSelect(id: string): void {
      const effort = id === 'default' ? null : (id as EffortLevel);
      if (effort === effortShown) return;
      if (setup) {
        setup.onEffort(effort);
        return;
      }
      setPendingEffort({ value: effort });
      getWs().send({ type: 'chat.effort_request', chatId, effort });
    },
    accountBackend,
    accountSelected: setup ? setup.accountId : (row?.account?.id ?? null),
    accountLabel: setup
      ? setup.accountId === null
        ? 'by strategy'
        : setup.accountId
      : (row?.account?.label ?? 'by strategy'),
    /** Takes effect from the next turn; the host's `chat.state` carrying the account confirms it. */
    onAccountSelect(accountId: string | null): void {
      if (setup) setup.onAccount(accountId);
      else getWs().send({ type: 'chat.account_request', chatId, preferredAccountId: accountId });
    },
  };
}

export type ChatSettings = ReturnType<typeof useChatSettings>;
