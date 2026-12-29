import { useState } from 'react';
import { SEND_CONFIRM_TIMEOUT_MS } from '@patch/wire/pending-confirm';
import { usePendingConfirm } from '@patch/client';
import { outgoingFiles, type OutgoingFile } from '../../lib/outgoingAttachments.js';
import { answerFor, type Answering } from '../decisions/deckView.js';
import type { ComposerAttachments } from './useComposerAttachments.js';

/** What a send carries beyond its text. */
export interface SendOptions {
  files?: OutgoingFile[];
  afterTurn?: boolean;
  interrupt?: boolean;
  dictated?: boolean;
  /** The decision card this message answers, with what was picked and edited on it. */
  answer?: Answering;
}

export type SubmitOptions = Pick<SendOptions, 'afterTurn' | 'interrupt' | 'dictated' | 'answer'>;

interface Options {
  att: ComposerAttachments;
  value: string;
  setValue(update: string | ((cur: string) => string)): void;
  /** Resolve `false` to say the send failed: the text and files come back. */
  onSend(message: string, opts: SendOptions): void | boolean | Promise<void | boolean>;
  sendBlocked: boolean;
  running: boolean;
  /** Stopping is offered, so a just-sent turn shows Stop until it is seen running. */
  canStop: boolean;
  onScheduleSend: ((message: string, at: string) => Promise<void>) | undefined;
  onAddToTodo: ((message: string, files: OutgoingFile[]) => Promise<boolean>) | undefined;
}

/** Sending the composer's text and files: restore on failure, schedule and add-to-todo. */
export function useSendPipeline({
  att,
  value,
  setValue,
  onSend,
  sendBlocked,
  running,
  canStop,
  onScheduleSend,
  onAddToTodo,
}: Options) {
  // A sent turn shows Stop until the host is seen running it.
  const pendingSend = usePendingConfirm<true>({
    settled: () => running,
    timeoutMs: SEND_CONFIRM_TIMEOUT_MS,
  });

  function finishSend(
    trimmed: string,
    files: OutgoingFile[],
    pending: typeof att.all,
    flags: SubmitOptions,
  ): void {
    const opts: SendOptions = {
      ...(files.length > 0 ? { files } : {}),
      ...(flags.afterTurn ? { afterTurn: true } : {}),
      ...(flags.interrupt ? { interrupt: true } : {}),
      ...(flags.dictated ? { dictated: true } : {}),
      ...(flags.answer ? { answer: flags.answer } : {}),
    };
    if (!running && canStop) pendingSend.request(true);
    const sentKeys = pending.map((a) => a.key);
    const unhide = (): void => {
      if (sentKeys.length > 0) att.hide(sentKeys, false);
    };
    if (sentKeys.length > 0) att.hide(sentKeys, true);
    const onAccepted = (): void => {
      if (pending.length === 0) return;
      att.release(pending);
      unhide();
    };
    const restore = (): void => {
      unhide();
      pendingSend.clear();
      setValue((cur) => (cur.length === 0 ? trimmed : cur));
    };
    let result: ReturnType<Options['onSend']>;
    try {
      result = onSend(trimmed, opts);
    } catch (err) {
      unhide();
      throw err;
    }
    if (result instanceof Promise) {
      void result
        .then((ok) => (ok === false ? restore() : onAccepted()))
        .catch((err) => {
          unhide();
          throw err;
        });
    } else {
      if (result === false) restore();
      else onAccepted();
    }
  }

  /** False when nothing was sent. */
  function submit(text: string, flags: SubmitOptions = {}): boolean {
    if (att.resolving || sendBlocked) return false;
    const trimmed = text.trim();
    // Files a send already took are hidden until the host has accepted it.
    const pending = att.visible;
    // An answer is allowed by its card's rules (a pick alone is one); any other message needs words or files.
    const allowed = flags.answer
      ? answerFor(flags.answer, trimmed, pending.length > 0).ok
      : trimmed !== '' || pending.length > 0;
    if (!allowed) return false;
    setValue('');
    finishSend(trimmed, outgoingFiles(att.scope.key, pending), pending, flags);
    return true;
  }

  const [scheduling, setScheduling] = useState<{ at: string; error: string | null } | null>(null);

  function openSchedule(): void {
    const d = new Date(Date.now() + 60 * 60 * 1000);
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    setScheduling({ at: d.toISOString().slice(0, 16), error: null });
  }

  async function confirmSchedule(): Promise<void> {
    if (!scheduling || !onScheduleSend) return;
    const when = new Date(scheduling.at);
    if (Number.isNaN(when.getTime()) || when.getTime() <= Date.now()) {
      setScheduling({ ...scheduling, error: 'Pick a time in the future' });
      return;
    }
    const text = value.trim();
    if (!text) return;
    try {
      await onScheduleSend(text, when.toISOString());
      setValue('');
      setScheduling(null);
    } catch (err) {
      setScheduling({ ...scheduling, error: (err as Error).message });
    }
  }

  function addToTodo(): void {
    const text = value.trim();
    const held = att.all;
    if (!onAddToTodo || (!text && held.length === 0)) return;
    void onAddToTodo(text, outgoingFiles(att.scope.key, held)).then((ok) => {
      if (ok === false) return;
      setValue('');
      if (held.length > 0) att.release(held);
    });
  }

  return {
    submit,
    pendingSend: pendingSend.pending,
    scheduling,
    setScheduling,
    openSchedule,
    confirmSchedule,
    addToTodo,
  };
}
