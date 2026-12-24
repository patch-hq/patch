import { useRouter, type Href } from 'expo-router';
import {
  errorCopy,
  backendIdForModel,
  harnessForModel,
  providerDescriptor,
  providerForModel,
  isReservedSpecialThread,
  modelSupportsEffort,
  type EffortLevel,
  type PermissionMode,
} from '@patch/wire';
import { CONFIRM_TIMEOUT_MS } from '@patch/wire/pending-confirm';
import { useAccountChoice } from '../../lib/useAccountChoice';
import { offeredPermissionModes, PERMISSION_MODE_ORDER } from '../../lib/permissionModes';
import {
  type ChatRow,
  useChatStore,
  useModelSwitchStore,
  usePendingSetting,
  hostAccount,
  usePresenceStore,
  hostDefaultModel,
  useLaneChanges,
  draftLinkedChat,
  linkedChatError,
  permissionModeLabel,
  changeNow,
} from '@patch/client';
import { useUiStore } from '../../stores/uiStore';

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
  /** The shared account the person picked for the chat; null is Automatic. */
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
  // A chat still waiting to be created on the server has no model yet when none was picked: it
  // reads the host's default, the model the new-chat screen showed and the host will start it on.
  const spawning = useLaneChanges(chatId).some(
    ({ entry }) => entry.kind === 'change' && entry.name === 'chat.spawn',
  );
  const spawnHostModel = usePresenceStore((s) =>
    spawning && row ? hostDefaultModel(s.hosts, row.hostId) : null,
  );
  const chatModel = setup ? setup.model : (row?.model ?? spawnHostModel);
  const chatMode = setup ? (setup.mode ?? undefined) : row?.permissionMode;
  const pendingMode = usePendingSetting<PermissionMode | undefined>({
    chatId,
    name: 'chat.settings',
    valueOf: (b: { permissionMode?: PermissionMode }) => b.permissionMode,
    settled: (value) => chatMode === value,
    timeoutMs: CONFIRM_TIMEOUT_MS,
    onFail: () => useUiStore.getState().pushError(errorCopy.title('modeNotSwitched')),
  });
  const permissionMode = pendingMode.shown(chatMode);

  const pendingModel = usePendingSetting<string | null>({
    chatId,
    name: 'chat.model',
    valueOf: (b: { model: string | null }) => b.model,
    settled: (value) => chatModel === value,
    timeoutMs: CONFIRM_TIMEOUT_MS,
    onFail: () => {
      useModelSwitchStore.getState().clear(chatId);
      useUiStore.getState().pushError(errorCopy.title('modelNotSwitched'));
    },
  });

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
    if (modelId === pendingModel.shown(chatModel)) return;
    const crossProvider =
      chatModel !== null && harnessForModel(modelId) !== harnessForModel(chatModel);
    if (crossProvider && !isReservedSpecialThread(chatId)) {
      startLinkedChat(modelId);
      return;
    }
    const userCount = (useChatStore.getState().timelines[chatId] ?? []).filter(
      (e) => e.kind === 'message' && e.role === 'user',
    ).length;
    useModelSwitchStore.getState().choose(chatId, chatModel, modelId, userCount);
    changeNow('chat.model', { chatId, model: modelId });
  };

  const chatEffort = setup ? setup.effort : (row?.effort ?? null);
  const pendingEffort = usePendingSetting<EffortLevel | null>({
    chatId,
    name: 'chat.effort',
    valueOf: (b: { effort: EffortLevel | null }) => b.effort,
    settled: (value) => chatEffort === value,
    timeoutMs: CONFIRM_TIMEOUT_MS,
    onFail: () => useUiStore.getState().pushError(errorCopy.title('effortNotSwitched')),
  });
  const effortShown = pendingEffort.shown(chatEffort);

  const offeredModes = offeredPermissionModes(chatModel);
  const settledAccount = setup ? setup.accountId : (row?.preferredAccountId ?? null);
  const pendingAccount = usePendingSetting<string | null>({
    chatId,
    name: 'chat.account',
    valueOf: (b: { preferredAccountId: string | null }) => b.preferredAccountId,
    settled: (value) => settledAccount === value,
    timeoutMs: CONFIRM_TIMEOUT_MS,
    onFail: () => useUiStore.getState().pushError(errorCopy.title('accountNotSwitched')),
  });
  const chatHostId = setup ? setup.hostId : (row?.hostId ?? null);
  const startsOnId = usePresenceStore(
    (s) => hostAccount(s.hosts, chatHostId, backendIdForModel(chatModel))?.activeAccountId,
  );
  const { choice: accounts, rows: accountUsage } = useAccountChoice({
    pinnedId: pendingAccount.shown(settledAccount),
    ranOnId: setup ? startsOnId : row?.account?.id,
    model: chatModel,
    hostId: chatHostId,
  });

  return {
    chatModel,
    chatModelShown: pendingModel.shown(chatModel),
    modelPending: pendingModel.pending,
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
      else changeNow('chat.settings', { chatId, permissionMode: id as PermissionMode });
    },
    showEffort: chatModel !== null && modelSupportsEffort(chatModel),
    effortShown,
    effortPending: pendingEffort.pending,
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
      changeNow('chat.effort', { chatId, effort });
    },
    accountBackend: providerDescriptor(providerForModel(chatModel)).backendId,
    accounts,
    accountUsage,
    accountPending: pendingAccount.pending,
    /** Takes effect from the next turn; the host's `chat.state` carrying the account confirms it. */
    onAccountSelect(accountId: string | null): void {
      if (accountId === pendingAccount.shown(settledAccount)) return;
      if (setup) {
        setup.onAccount(accountId);
        return;
      }
      changeNow('chat.account', { chatId, preferredAccountId: accountId });
    },
  };
}

export type ChatSettings = ReturnType<typeof useChatSettings>;
