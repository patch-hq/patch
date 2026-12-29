import { useState } from 'react';
import { errorCopy, type DecisionAnswer } from '@patch/wire';
import type { HookRunResult } from '@patch/wire/hooks';
import { api } from '../api/rest.js';
import {
  markDictatedSend,
  outbox,
  shownCards,
  useComposerDraftStore,
  useDeckStore,
} from '@patch/client';
import { noteAdvice, sendMessage } from '../lib/outbox.js';
import type { OutgoingFile } from '../lib/outgoingAttachments.js';
import type { SendOptions } from '../components/composer/useSendPipeline.js';
import { answerFor } from '../components/decisions/deckView.js';
import { runSlashCommands } from '../lib/slashCommands.js';
import { type ChatRow, type Connection } from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';

interface HookBlock {
  message: string;
  files: OutgoingFile[];
  results: HookRunResult[];
  afterTurn: boolean;
  interrupt: boolean;
  answers?: DecisionAnswer;
}

/**
 * The composer's send: a turn edit becomes a fork, a slash command runs instead
 * of sending, and an ordinary message is echoed into the stream, held while the
 * hooks check it (spec/20 § Checking a message), then released — or withdrawn
 * and shown as a block card.
 */
export function useSend(opts: {
  chatId: string;
  ws: Connection | null;
  row: ChatRow | undefined;
  turnEdit: { seq: number } | null;
  handleFork: (seq: number, message: string, files: OutgoingFile[]) => Promise<boolean>;
  endTurnEdit: () => void;
}) {
  const { chatId, ws, row, turnEdit, handleFork, endTurnEdit } = opts;
  const pushError = useUiStore((s) => s.pushError);
  const [hookBlock, setHookBlock] = useState<HookBlock | null>(null);

  // Echo the turn and queue it for delivery. `held` keeps it from delivery until
  // the hook check releases or discards it. Resolves to the turn's localId, or
  // null when it could not be stored (said in a toast).
  function echoTurn(
    message: string,
    files: OutgoingFile[],
    afterTurn: boolean,
    interrupt: boolean,
    held: boolean,
    answers?: DecisionAnswer,
  ): Promise<string | null> {
    return sendMessage(chatId, message, files, {
      ...(afterTurn ? { afterTurn: true } : {}),
      ...(interrupt ? { interrupt: true } : {}),
      ...(held ? { held: true } : {}),
      ...(answers ? { answers } : {}),
    }).then((localId) => {
      // The answered card leaves the dock at once; the deck moves on to the next one.
      if (localId !== null && answers) useDeckStore.getState().answered(chatId, shownCards(chatId));
      return localId;
    });
  }

  // Resolves true once a turn went to the agent and false when a fork or a
  // hook block stopped it (the composer restores the text); undefined when a
  // slash command was handled here, or there was no connection (said in a toast).
  async function handleSend(
    message: string,
    { files, afterTurn = false, interrupt = false, dictated = false, answer }: SendOptions = {},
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
    let answers: DecisionAnswer | undefined;
    if (answer) {
      const result = answerFor(answer, message, (files ?? []).length > 0);
      if (!result.ok) {
        pushError(errorCopy.failed('send'), { detail: result.problem });
        return false;
      }
      message = result.message;
      answers = result.answers;
    }
    const localId = await echoTurn(message, files ?? [], afterTurn, interrupt, true, answers);
    if (localId === null) return false;
    if (dictated) markDictatedSend(localId);
    const check = await api.checkHooks(chatId, message, files ?? []);
    if (check.decision === 'block') {
      outbox.discard(chatId, localId);
      setHookBlock({
        message,
        files: files ?? [],
        results: check.results,
        afterTurn,
        interrupt,
        ...(answers ? { answers } : {}),
      });
      return false;
    }
    noteAdvice(chatId, localId, check.results);
    outbox.release(chatId, localId);
    return true;
  }

  // "Send anyway": past every hook check, with the results the block card already has.
  /** True when the blocked message went out. */
  function handleHookSendAnyway(): boolean {
    if (!hookBlock) return false;
    const { message, files, results, afterTurn, interrupt, answers } = hookBlock;
    setHookBlock(null);
    if (!ws) {
      pushError(errorCopy.title('notConnected'));
      return false;
    }
    void echoTurn(message, files, afterTurn, interrupt, false, answers).then((localId) => {
      if (localId !== null) noteAdvice(chatId, localId, results);
    });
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
    hookBlock,
    handleHookSendAnyway,
    handleHookEdit,
    handleHookUseSuggestion,
  };
}
