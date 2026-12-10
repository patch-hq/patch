import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { errorCopy } from '@patch/wire';
import type { HookRunResult } from '@patch/wire/hooks';
import { api } from '../api/rest.js';
import type { PatchWs } from '../api/ws.js';
import { markDictatedSend } from '../lib/dictatedSends.js';
import { cancelHeld, releaseHeld, sendMessage, type OutgoingFile } from '../lib/sendQueue.js';
import type { SendOptions } from '../components/composer/useSendPipeline.js';
import { runSlashCommands } from '../lib/slashCommands.js';
import { useChatStore } from '../stores/chatStore.js';
import type { ChatRow } from '../stores/types.js';
import { useComposerDraftStore } from '../stores/composerDraftStore.js';
import { useUiStore } from '../stores/uiStore.js';

interface HookBlock {
  message: string;
  files: OutgoingFile[];
  results: HookRunResult[];
  afterTurn: boolean;
  interrupt: boolean;
}

/**
 * The composer's send: a turn edit becomes a fork, a slash command runs instead
 * of sending, and an ordinary message is echoed into the stream, held while the
 * hooks check it (spec/20 § Checking a message), then released — or withdrawn
 * and shown as a block card.
 */
export function useSend(opts: {
  chatId: string;
  ws: PatchWs | null;
  row: ChatRow | undefined;
  turnEdit: { seq: number } | null;
  handleFork: (seq: number, message: string, files: OutgoingFile[]) => Promise<boolean>;
  endTurnEdit: () => void;
  handlePromote: (localId: string) => void;
}) {
  const { chatId, ws, row, turnEdit, handleFork, endTurnEdit, handlePromote } = opts;
  const navigate = useNavigate();
  const pushError = useUiStore((s) => s.pushError);
  const [hookChecking, setHookChecking] = useState(false);
  const [hookBlock, setHookBlock] = useState<HookBlock | null>(null);

  // Echo the turn and queue it for delivery. `hold` keeps it from delivery until
  // releaseHeld / cancelHeld. Returns the turn's localId.
  function echoTurn(
    message: string,
    files: OutgoingFile[],
    afterTurn: boolean,
    interrupt: boolean,
    hold: boolean,
  ): string {
    if (!ws) throw new Error('not connected');
    return sendMessage(chatId, message, files, {
      send: (e) => ws.send(e),
      ...(afterTurn ? { afterTurn: true } : {}),
      ...(interrupt ? { onDelivered: handlePromote } : {}),
      ...(hold ? { hold: true } : {}),
    });
  }

  function attachAdvise(localId: string, results: HookRunResult[]): void {
    const advise = (Array.isArray(results) ? results : []).filter(
      (r) => r.status !== 'ok' || r.decision === 'advise',
    );
    if (advise.length === 0) return;
    useChatStore.getState().patchLocalMessage(chatId, localId, {
      hookAdvise: advise.map((r) => ({
        hookId: r.hookId,
        hookName: r.hookName,
        ...(r.status !== 'ok'
          ? { analysis: `Hook failed: ${r.error ?? r.status}` }
          : r.analysis !== undefined
            ? { analysis: r.analysis }
            : {}),
      })),
    });
  }

  // Resolves true once a turn went to the agent and false when a fork or a
  // hook block stopped it (the composer restores the text); undefined when a
  // slash command was handled here, or there was no connection (said in a toast).
  async function handleSend(
    message: string,
    { files, afterTurn = false, interrupt = false, dictated = false }: SendOptions = {},
  ): Promise<boolean | void> {
    if (turnEdit) {
      const ok = await handleFork(turnEdit.seq, message.trim(), files ?? []);
      if (!ok) return false;
      endTurnEdit();
      return true;
    }
    const turn = runSlashCommands(message, {
      chatId,
      row,
      ws,
      navigate,
      send: (m) => void handleSend(m),
    });
    if (turn === null) return;
    message = turn;
    if (!ws) {
      pushError(errorCopy.title('notConnected'));
      return;
    }
    // Echoed now and held back until the hook check lands, so Send never waits
    // on a server round trip; a block withdraws the echo again.
    setHookChecking(true);
    const localId = echoTurn(message, files ?? [], afterTurn, interrupt, true);
    if (dictated) markDictatedSend(localId);
    let check: Awaited<ReturnType<typeof api.checkHooks>>;
    try {
      check = await api.checkHooks(chatId, message, files ?? []);
    } finally {
      setHookChecking(false);
    }
    if (check.decision === 'block') {
      cancelHeld(chatId, localId);
      setHookBlock({ message, files: files ?? [], results: check.results, afterTurn, interrupt });
      return false;
    }
    attachAdvise(localId, check.results);
    releaseHeld(chatId, localId);
    return true;
  }

  // "Send anyway": past every hook check, with the results the block card already has.
  /** True when the blocked message went out. */
  function handleHookSendAnyway(): boolean {
    if (!hookBlock) return false;
    const { message, files, results, afterTurn, interrupt } = hookBlock;
    setHookBlock(null);
    if (!ws) {
      pushError(errorCopy.title('notConnected'));
      return false;
    }
    attachAdvise(echoTurn(message, files, afterTurn, interrupt, false), results);
    return true;
  }

  function handleHookEdit(): void {
    setHookBlock(null);
  }

  function handleHookUseSuggestion(suggestion: string): void {
    useComposerDraftStore.getState().replaceDraft(chatId, suggestion);
    setHookBlock(null);
  }

  return {
    handleSend,
    hookChecking,
    hookBlock,
    handleHookSendAnyway,
    handleHookEdit,
    handleHookUseSuggestion,
  };
}
