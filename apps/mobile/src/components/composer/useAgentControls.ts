// The composer's standing settings for the next turn: model, thinking effort,
// permission mode and account (spec/15 § Composer). Each pick is a socket frame
// the host answers with `chat.state`; until it does the pick reads dimmed, and
// if it never does the control goes back and says so (NO FALLBACK). A new chat
// has no chat to send to, so its `setup` owns the picks instead.

import React from 'react';
import {
  ShieldCheck,
  ShieldOff,
  ShieldAlert,
  ShieldQuestion,
  ShieldEllipsis,
} from 'lucide-react-native';
import { useRouter, type Href } from 'expo-router';
import {
  harnessForModel,
  isReservedSpecialThread,
  modelSupportsEffort,
  providerDescriptor,
  providerForModel,
  errorCopy,
  type EffortLevel,
  type PermissionMode,
} from '@patch/wire';
import { getWs } from '../../api/ws';
import { draftLinkedChat, linkedChatError } from '../../lib/linkedChat';
import {
  PERMISSION_MODE_ORDER,
  offeredPermissionModes,
  permissionModeLabel,
} from '../../lib/permissionModes';
import { useUiStore } from '../../stores/uiStore';
import type { ChatRow } from '../../stores/types';
import type { NewChatSetup } from '../Composer';

/**
 * How long the pill waits for the host to confirm a model change before it
 * says the switch did not happen — web's `MODEL_CONFIRM_TIMEOUT_MS`, for the
 * same reason: a host too old to know `chat.model_request` never answers, and
 * a pill left naming a model the chat is not on is a silent failure.
 */
export const MODEL_CONFIRM_TIMEOUT_MS = 8000;

const EFFORT_LEVELS: readonly EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];
export const EFFORT_LABELS: Record<EffortLevel, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};

/** The shield's glyph for each mode: what the next turn is allowed to do. */
export function permissionModeIcon(mode: PermissionMode | string): typeof ShieldCheck {
  switch (mode) {
    case 'acceptEdits':
      return ShieldEllipsis;
    case 'plan':
      return ShieldQuestion;
    case 'auto':
      return ShieldAlert;
    case 'bypassPermissions':
      return ShieldOff;
    default:
      return ShieldCheck;
  }
}

export function useAgentControls(chatId: string, row: ChatRow | undefined, setup?: NewChatSetup) {
  const permissionMode = setup ? (setup.mode ?? undefined) : row?.permissionMode;
  const chatModel = setup ? setup.model : (row?.model ?? null);

  // Model pill (spec/15 § Composer — Model pill; parity with web's header
  // crumb, spec/14 § Model selector). A pick sends `chat.model_request` on the
  // socket; the host's answer is the `chat.state` that lands on `row.model`.
  // Until it lands the pill reads the pending pick, dimmed; if it never lands
  // the pill goes back and says so (NO FALLBACK).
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
  // spec/04 § Provider switches — a chat keeps one provider for its life.
  // Picking another provider's model starts a new chat linked to this one: the
  // server drafts it and it opens on the new-chat screen, its first message
  // ready to read, edit and send. The Manager change in place.
  const linkedRouter = useRouter();
  const startLinkedChat = (modelId: string): void => {
    draftLinkedChat(chatId, modelId).then(
      (route) => linkedRouter.push(route as Href),
      (err: unknown) =>
        useUiStore
          .getState()
          .pushError(errorCopy.title('linkedChatFailed'), { detail: linkedChatError(err) }),
    );
  };

  const sendModelChange = (modelId: string): void => {
    setPendingModel(modelId);
    getWs().send({ type: 'chat.model_request', chatId, model: modelId });
  };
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
    sendModelChange(modelId);
  };
  // Effort (spec/04 § Effort; parity with web's effort pill, spec/14 §
  // Composer — Effort control). Claude backend only. Same pending rule as the
  // model pill: the pick reads dimmed until the host's `chat.state` carries
  // it, and goes back with an error if it never does (NO FALLBACK).
  const showEffort = chatModel !== null && modelSupportsEffort(chatModel);
  const [pendingEffort, setPendingEffort] = React.useState<{ value: EffortLevel | null } | null>(
    null,
  );
  const chatEffort = setup ? setup.effort : (row?.effort ?? null);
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
  const [effortMenuOpen, setEffortMenuOpen] = React.useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = React.useState(false);
  const effortItems = [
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
  ];
  const onEffortSelect = (id: string): void => {
    setEffortMenuOpen(false);
    const effort = id === 'default' ? null : (id as EffortLevel);
    if (effort === effortShown) return;
    if (setup) {
      setup.onEffort(effort);
      return;
    }
    setPendingEffort({ value: effort });
    getWs().send({ type: 'chat.effort_request', chatId, effort });
  };

  // Padlock (spec/15 § Composer — Permission mode padlock): the mode list,
  // friendly names, modes the model cannot run greyed but still listed so the
  // user can see why they are not on offer. The mode in force is ticked.
  const [modeMenuOpen, setModeMenuOpen] = React.useState(false);
  const offeredModes = offeredPermissionModes(chatModel);
  const modeItems = PERMISSION_MODE_ORDER.map((m) => ({
    id: m,
    label: permissionModeLabel(m),
    testID: `permission-mode-option-${m}`,
    disabled: !offeredModes.includes(m),
    selected: m === permissionMode,
    destructive: m === 'bypassPermissions',
  }));
  const onModeSelect = (id: string): void => {
    if (id === permissionMode) return;
    if (setup) {
      setup.onMode(id as PermissionMode);
      return;
    }
    getWs().send({ type: 'chat.settings', chatId, permissionMode: id as PermissionMode });
  };
  const ModeIcon = permissionModeIcon(permissionMode ?? 'default');
  const accountBackend = providerDescriptor(providerForModel(chatModel)).backendId;
  const accountSelected = setup ? setup.accountId : (row?.account?.id ?? null);
  const onAccountSelect = (accountId: string | null): void => {
    if (setup) {
      setup.onAccount(accountId);
      return;
    }
    // Takes effect from the chat's next turn; the host's chat.state carrying
    // the new account is the confirmation.
    getWs().send({ type: 'chat.account_request', chatId, preferredAccountId: accountId });
  };
  const bypass = permissionMode === 'bypassPermissions';

  return {
    permissionMode,
    chatModel,
    pendingModel,
    chooseModel,
    showEffort,
    pendingEffort,
    effortShown,
    effortMenuOpen,
    setEffortMenuOpen,
    effortItems,
    onEffortSelect,
    modeMenuOpen,
    setModeMenuOpen,
    modeItems,
    onModeSelect,
    ModeIcon,
    accountMenuOpen,
    setAccountMenuOpen,
    accountBackend,
    accountSelected,
    onAccountSelect,
    bypass,
  };
}
