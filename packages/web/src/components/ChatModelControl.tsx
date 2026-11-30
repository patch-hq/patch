// ChatModelControl — the model a chat runs on, and the control that changes it
// (spec/14 § Model selector). It sits in the composer's action row beside the
// approval mode: both are standing settings for the NEXT turn, so they belong
// with the message about to be sent rather than in the header.

import { useEffect, useRef, useState, type JSX } from 'react';
import { harnessForModel, isReservedSpecialThread, lockableAccounts } from '@patch/wire';
import { Cpu, UserRound } from 'lucide-react';
import { useChatStore } from '../stores/chatStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useModelSwitchStore } from '../stores/modelSwitchStore.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { ModelPicker } from './ModelPicker.js';
import { PopupSelect } from './PopupSelect.js';
import { usePopupPlacement } from '../lib/popupPlacement.js';
import { useDismissOnClickOff } from '../lib/dismissOnClickOff.js';
import { loadModels } from '../lib/models.js';
import { getActiveWs } from '../api/ws.js';
import { useNavigate } from 'react-router-dom';
import { draftLinkedChat, linkedChatError } from '../lib/linkedChat.js';
import { isRunning } from '../stores/types.js';

/**
 * How long the control waits for the host to confirm a model change before it
 * says the switch did not happen (spec/14 § Model selector). The confirmation
 * is a `chat.state` the host emits the moment it applies the change, so this is
 * a network round trip, not a turn — but a machine running a host too old to
 * know `chat.model_request` will never answer at all, and leaving the pill
 * reading a model the chat is not on is exactly the silent failure the app
 * forbids.
 */
const MODEL_CONFIRM_TIMEOUT_MS = 8000;

export function ChatModelControl({ chatId }: { chatId: string }): JSX.Element | null {
  const row = useChatStore((s) => s.chats[chatId]);
  if (!row) return null;
  return (
    <>
      <ModelControl chatId={chatId} />
      <AccountControl chatId={chatId} />
    </>
  );
}

/**
 * Which account the chat is locked to (spec/10 § Backend credentials —
 * preferred account); Automatic follows the account strategy. With more than one connected account for the chat's
 * backend it is a select drawn like the approval-mode select beside it; with
 * one there is nothing to choose, so it stays a plain readout of the account
 * the latest turn ran on. The choice is held as pending until the host
 * confirms it on `chat.state`, and a host that never answers is reported.
 */
export function AccountControl({
  chatId,
  changeLabel,
  testId = 'chat-account',
}: {
  chatId: string;
  /** Reads as an action ("Change account") instead of naming the choice. */
  changeLabel?: string;
  testId?: string;
}): JSX.Element | null {
  const row = useChatStore((s) => s.chats[chatId])!;
  const pushError = useUiStore((s) => s.pushError);
  const hostLabel = usePresenceStore((s) =>
    (s.hosts[row.hostId]?.host?.hostName ?? row.hostId).trim(),
  );
  const shared = usePreferencesStore((s) => s.shared?.secrets);
  // A Bedrock account runs only on its own host, so it is offered only there.
  const accounts = lockableAccounts(shared, row.model, row.hostId);
  const choices = accounts.filter((a) => a.connected);
  // `undefined` is "no change pending"; null is a pending "by strategy".
  const [pending, setPending] = useState<string | null | undefined>(undefined);
  const settled = row.preferredAccountId ?? null;
  useEffect(() => {
    if (pending !== undefined && settled === pending) setPending(undefined);
  }, [pending, settled]);
  useEffect(() => {
    if (pending === undefined) return;
    const t = setTimeout(() => {
      setPending(undefined);
      pushError(`${hostLabel} did not switch the account — this chat is unchanged`);
    }, MODEL_CONFIRM_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [pending, hostLabel, pushError]);

  if (choices.length < 2) {
    if (changeLabel !== undefined) return null;
    return row.account ? (
      <span
        className="model-pill chat-account"
        data-testid="chat-account"
        title={`The latest turn ran on the ${row.account.label} account`}
      >
        <UserRound size={18} aria-hidden />
        <span className="setting-word" data-collapsible="">
          {row.account.label}
        </span>
      </span>
    ) : null;
  }
  const shown = pending !== undefined ? pending : settled;
  // The trigger names the account the chat is on: the one it is locked to, or
  // under Switch automatically the one its latest turn ran on.
  const locked = shown !== null ? choices.find((a) => a.id === shown) : undefined;
  const onNow = locked?.label ?? row.account?.label;
  return (
    <PopupSelect
      testId={testId}
      ariaLabel="Account"
      icon={<UserRound size={18} aria-hidden />}
      {...(changeLabel === undefined ? { triggerLabel: onNow ?? 'Automatic' } : {})}
      // No native tooltip: one already showing when the list opens draws over it,
      // and the Automatic option already names the account in use.
      pending={pending !== undefined}
      value={changeLabel !== undefined ? '__change' : (shown ?? '')}
      onChange={(v) => {
        const next = v === '' ? null : v;
        if (next === settled) return;
        setPending(next);
        getActiveWs()?.send({
          type: 'chat.account_request',
          chatId: row.chatId,
          preferredAccountId: next,
        });
      }}
      options={[
        ...(changeLabel !== undefined
          ? [{ value: '__change', label: changeLabel, hidden: true, disabled: true }]
          : []),
        {
          value: '',
          label: 'Switch automatically',
          ...(row.account && settled === null
            ? { description: `Current: ${row.account.label}` }
            : {}),
        },
        ...choices.map((a) => ({
          value: a.id,
          label: a.bedrock ? `Always ${a.label} (pay per use)` : `Always ${a.label}`,
        })),
      ]}
    />
  );
}

export function ModelControl({
  chatId,
  testId = 'chat-model',
  triggerLabel,
}: {
  chatId: string;
  testId?: string;
  /** Reads as an action ("Change model") instead of naming the model. */
  triggerLabel?: string;
}): JSX.Element {
  const row = useChatStore((s) => s.chats[chatId])!;
  const pushError = useUiStore((s) => s.pushError);
  const hostLabel = usePresenceStore((s) =>
    (s.hosts[row.hostId]?.host?.hostName ?? row.hostId).trim(),
  );
  // spec/04 § Model — the composer's model readout is also the model control. The chosen
  // model is held here as PENDING until the host confirms it on `chat.state`;
  // the pill reads the pending value so the click has an effect, but marked as
  // not-yet-settled, because until the host answers the chat is still on the old
  // one. NO FALLBACK: a host that never answers is reported, not waited on
  // forever.
  const [modelOpen, setModelOpen] = useState(false);
  const [pendingModel, setPendingModel] = useState<string | null>(null);
  const modelAnchorRef = useRef<HTMLDivElement | null>(null);
  // The pop-up is PORTALLED to the body (the `crumb` variant), so it is not
  // inside the anchor and has to be a
  // click-off region in its own right — without it a pointer-down on the list
  // reads as a press outside, and the list closes before the click can ever
  // reach an option.
  const modelPopupRef = useRef<HTMLDivElement | null>(null);
  const modelPlacement = usePopupPlacement(modelAnchorRef, modelOpen);
  useDismissOnClickOff(modelOpen, [modelAnchorRef, modelPopupRef], () => setModelOpen(false));
  // The catalogue is per HOST — offering this surface's last-loaded list for
  // a chat on another host would show models that host cannot run. Loaded on
  // mount, not on open, because the pill itself reads the catalogue's name.
  // With no model reported there is no name to read, so the catalogue waits
  // for the pop-up to open instead.
  // A Manager or Speakers thread that has not reported a model yet (its host
  // puts it on the account's Manager model as soon as it can) reads that
  // model, not an empty "Choose a model…": it is the one its next turn starts on.
  const specialThreadModel = usePreferencesStore((s) => s.preferences.specialThreadModel);
  const shownModel =
    row.model ??
    (isReservedSpecialThread(row.chatId) && specialThreadModel ? specialThreadModel : null);
  const wantsCatalogue = shownModel != null || modelOpen;
  useEffect(() => {
    if (!wantsCatalogue) return;
    void loadModels(row.hostId === '' ? null : row.hostId);
  }, [row.hostId, wantsCatalogue]);
  // The host's answer IS the new `row.model`; landing on it settles the pill.
  useEffect(() => {
    if (pendingModel !== null && row.model === pendingModel) setPendingModel(null);
  }, [pendingModel, row.model]);
  useEffect(() => {
    if (pendingModel === null) return;
    const t = setTimeout(() => {
      setPendingModel(null);
      useModelSwitchStore.getState().clear(row.chatId);
      pushError(
        `${hostLabel} did not switch the model — this chat is still on ${row.model ?? 'its previous model'}`,
      );
    }, MODEL_CONFIRM_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [pendingModel, hostLabel, row.model, row.chatId, pushError]);

  // spec/04 § Provider switches — a chat keeps one provider for its life.
  // Choosing another provider's model starts a new chat linked to this one: the
  // server drafts it and it opens on the new-chat screen, its first message
  // ready to read, edit and send. The Manager and Speakers change in place.
  const navigate = useNavigate();
  const [drafting, setDrafting] = useState(false);
  function startLinkedChat(modelId: string): void {
    if (drafting) return;
    setDrafting(true);
    draftLinkedChat(row.chatId, modelId).then(
      (path) => {
        setDrafting(false);
        navigate(path);
      },
      (err: unknown) => {
        setDrafting(false);
        pushError(`Could not start a linked chat: ${linkedChatError(err)}`);
      },
    );
  }

  function sendModelChange(modelId: string): void {
    setPendingModel(modelId);
    const userCount = (useChatStore.getState().timelines[row.chatId] ?? []).filter(
      (e) => e.kind === 'message' && e.role === 'user',
    ).length;
    useModelSwitchStore.getState().choose(row.chatId, row.model, modelId, userCount);
    // Sent on the live socket, not REST: the acknowledgement is a broadcast
    // `chat.state`, which every surface holding this chat needs anyway.
    getActiveWs()?.send({ type: 'chat.model_request', chatId: row.chatId, model: modelId });
  }

  function chooseModel(modelId: string): void {
    setModelOpen(false);
    if (modelId === row.model) return;
    const crossProvider =
      row.model != null && harnessForModel(modelId) !== harnessForModel(row.model);
    if (crossProvider && !isReservedSpecialThread(row.chatId)) {
      startLinkedChat(modelId);
      return;
    }
    sendModelChange(modelId);
  }

  return (
    <>
      <ModelPicker
        selected={pendingModel ?? shownModel}
        lockedAccountId={row.preferredAccountId ?? null}
        pending={pendingModel !== null}
        onSelect={chooseModel}
        open={modelOpen}
        onToggle={() => setModelOpen((v) => !v)}
        anchorRef={modelAnchorRef}
        popupRef={modelPopupRef}
        placement={modelPlacement}
        testId={testId}
        triggerLabel={triggerLabel}
        {...(triggerLabel === undefined ? { icon: <Cpu size={18} aria-hidden /> } : {})}
        compact
        variant="crumb"
        // A switch lands on the NEXT turn, so while one is running the pop-up
        // says which turn it affects — presenting it as instant would
        // misdescribe the reply streaming underneath it (spec/04 § Model).
        note={
          isRunning(row)
            ? 'Applies to your next message — this turn keeps its model'
            : 'Applies to your next message'
        }
      />
    </>
  );
}
