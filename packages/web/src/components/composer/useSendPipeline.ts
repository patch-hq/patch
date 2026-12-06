import { useEffect, useRef, useState } from 'react';
import { outgoingFiles, promotedFiles } from '../../lib/outgoingAttachments.js';
import type { OutgoingFile } from '../../lib/sendQueue.js';
import type { ComposerAttachments } from './useComposerAttachments.js';

/** What a send carries beyond its text. */
export interface SendOptions {
  files?: OutgoingFile[];
  /** The real chat id, when the composer had to create the chat first. */
  chatId?: string;
  afterTurn?: boolean;
  interrupt?: boolean;
  dictated?: boolean;
}

export type SubmitOptions = Pick<SendOptions, 'afterTurn' | 'interrupt' | 'dictated'>;

interface Options {
  chatId: string;
  att: ComposerAttachments;
  value: string;
  setValue(update: string | ((cur: string) => string)): void;
  /** Resolve `false` to say the send failed: the text and files come back. */
  onSend(message: string, opts: SendOptions): void | boolean | Promise<void | boolean>;
  edit: { onSave(text: string): void; allowEmpty?: boolean } | undefined;
  /** Creates the real chat when this composer is a new chat's; null aborts. */
  resolveChatId: (() => Promise<string | null>) | undefined;
  sendBlocked: boolean;
  running: boolean;
  /** Stopping is offered, so a just-sent turn shows Stop until it is seen running. */
  canStop: boolean;
  onScheduleSend: ((message: string, at: string) => Promise<void>) | undefined;
  onAddToTodo: ((message: string, files: OutgoingFile[]) => Promise<boolean>) | undefined;
}

/** Sending the composer's text and files: new-chat creation, the in-flight guard, restore on failure, schedule and add-to-todo. */
export function useSendPipeline({
  chatId,
  att,
  value,
  setValue,
  onSend,
  edit,
  resolveChatId,
  sendBlocked,
  running,
  canStop,
  onScheduleSend,
  onAddToTodo,
}: Options) {
  const inFlight = useRef(false);
  const [pendingSend, setPendingSend] = useState(false);
  useEffect(() => {
    if (running) setPendingSend(false);
  }, [running]);
  useEffect(() => {
    if (!pendingSend) return;
    const t = setTimeout(() => setPendingSend(false), 10_000);
    return () => clearTimeout(t);
  }, [pendingSend]);

  function finishSend(
    trimmed: string,
    files: OutgoingFile[],
    pending: typeof att.all,
    resolvedChatId: string | undefined,
    flags: SubmitOptions,
  ): void {
    const opts: SendOptions = {
      ...(files.length > 0 ? { files } : {}),
      ...(resolvedChatId !== undefined ? { chatId: resolvedChatId } : {}),
      ...(flags.afterTurn ? { afterTurn: true } : {}),
      ...(flags.interrupt ? { interrupt: true } : {}),
      ...(flags.dictated ? { dictated: true } : {}),
    };
    if (!running && canStop) setPendingSend(true);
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
      setPendingSend(false);
      setValue((cur) => (cur.length === 0 ? trimmed : cur));
    };
    let result: ReturnType<Options['onSend']>;
    try {
      result = onSend(trimmed, opts);
    } catch (err) {
      inFlight.current = false;
      unhide();
      throw err;
    }
    if (result instanceof Promise) {
      void result
        .then((ok) => (ok === false ? restore() : onAccepted()))
        .catch((err) => {
          unhide();
          throw err;
        })
        .finally(() => {
          inFlight.current = false;
        });
    } else {
      inFlight.current = false;
      if (result === false) restore();
      else onAccepted();
    }
  }

  /** False when nothing was sent. */
  function submit(text: string, flags: SubmitOptions = {}): boolean {
    if (att.resolving) return false;
    if (edit) {
      const edited = text.trim();
      if (!edited && !edit.allowEmpty) return false;
      edit.onSave(edited);
      return true;
    }
    if (sendBlocked || inFlight.current) return false;
    const trimmed = text.trim();
    const pending = att.all;
    if (!trimmed && pending.length === 0) return false;
    inFlight.current = true;

    if (pending.length > 0 && resolveChatId) {
      setValue(text);
      att.setResolving(true);
      void (async () => {
        let target: string | null;
        try {
          target = await resolveChatId();
        } finally {
          att.setResolving(false);
        }
        if (!target) {
          inFlight.current = false;
          return;
        }
        const files = await promotedFiles(att.scope.key, target, pending);
        setValue('');
        finishSend(trimmed, files, pending, target, flags);
      })();
      return true;
    }

    setValue('');
    finishSend(
      trimmed,
      outgoingFiles(att.scope.key, pending),
      pending,
      pending.length > 0 ? chatId : undefined,
      flags,
    );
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
    pendingSend,
    scheduling,
    setScheduling,
    openSchedule,
    confirmSchedule,
    addToTodo,
  };
}
