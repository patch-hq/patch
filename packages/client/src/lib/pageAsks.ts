// What script in a frame asks to put to the chat: an artifact's page (spec/14 § Artifacts — Page
// actions) or an MCP app (§ MCP Apps). The app cannot vouch for that script, so it only asks: the
// user is shown exactly what would be sent, outside the frame, and it goes once they press Send,
// which they can when the end of it has been on screen.

import { useCallback, useEffect, useRef, useState } from 'react';
import { MAX_QUOTE_CHARS, markHidden } from '@patch/wire';
import { ApiError } from '../rest/request.js';
import { mediaApi } from '../rest/endpoints/media.js';
import { artifactOf } from './mediaLinks.js';

export interface PageAsk {
  id: string;
  text: string;
  /** Tells the frame what became of it: null once it is sent, otherwise why it was not. */
  answer: (error: string | null) => void;
}

export interface PageAsksShown {
  asks: readonly PageAsk[];
  /** False until the end of it has been on screen, while a change is too new to have been read, or a send is under way. */
  ready: boolean;
}

const NONE: PageAsksShown = { asks: [], ready: false };
/** A frame must not be able to put words, or Send itself, under a press already on its way. */
export const PAGE_ASKS_READ_MS = 500;
/** More than this waiting is a page asking by itself. */
export const MAX_PAGE_ASKS = 20;

/** One Send as one message: a line for each thing asked. */
const textOf = (asks: readonly PageAsk[]): string => asks.map((a) => a.text).join('\n');

/** What one open frame has asked for and the user has not yet answered. */
export class PageAskGate {
  private asks: readonly PageAsk[] = [];
  private sending = false;
  private endShown = false;
  private unread: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly on: {
      /** How many may wait at once. */
      most: number;
      send: (asks: readonly PageAsk[]) => Promise<unknown>;
      changed: (shown: PageAsksShown) => void;
      failed: (e: Error) => void;
    },
  ) {}

  ask(asked: PageAsk): void {
    if (this.asks.some((a) => a.id === asked.id)) return;
    const next = [...this.asks, { ...asked, text: markHidden(asked.text) }];
    if (next.length > this.on.most) return asked.answer('Too much is waiting to be sent.');
    if (textOf(next).length > MAX_QUOTE_CHARS)
      return asked.answer(`What is waiting to be sent is over ${MAX_QUOTE_CHARS} characters.`);
    this.asks = next;
    this.endShown = false;
    if (this.unread) clearTimeout(this.unread);
    this.unread = setTimeout(() => {
      this.unread = null;
      this.changed();
    }, PAGE_ASKS_READ_MS);
    this.changed();
  }

  /** The end of what is waiting has been on screen: said by whatever draws it. */
  reachedEnd(): void {
    if (this.endShown) return;
    this.endShown = true;
    this.changed();
  }

  discard(): void {
    if (this.sending) return;
    this.settle(this.asks, 'It was not sent.');
    this.changed();
  }

  /** Sends what is shown. It stays if the server could not take it, unless the server refused it. */
  async send(): Promise<void> {
    if (!this.ready()) return;
    const shown = this.asks;
    this.sending = true;
    this.changed();
    try {
      await this.on.send(shown);
      this.settle(shown, null);
    } catch (e) {
      this.on.failed(e as Error);
      if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 429)
        this.settle(shown, e.message);
    } finally {
      this.sending = false;
      this.changed();
    }
  }

  close(): void {
    if (this.unread) clearTimeout(this.unread);
    this.unread = null;
    this.asks = [];
  }

  private ready(): boolean {
    return this.asks.length > 0 && this.endShown && !this.sending && this.unread === null;
  }

  private settle(done: readonly PageAsk[], error: string | null): void {
    this.asks = this.asks.filter((a) => !done.includes(a));
    for (const a of done) a.answer(error);
  }

  private changed(): void {
    this.on.changed({ asks: this.asks, ready: this.ready() });
  }
}

/** What an artifact's page is told of an action it asked for. */
export type PageActionAnswer = { type: 'patch:artifact-action-answer'; id: string } & (
  | { ok: true }
  | { ok: false; error: string }
);

/** The action in a message already known to come from the page's own frame; null for anything else it says. */
export function pageAskIn(
  message: unknown,
  reply: (answer: PageActionAnswer) => void,
): PageAsk | null {
  const m = message as { type?: unknown; id?: unknown; text?: unknown } | null;
  if (typeof m !== 'object' || m?.type !== 'patch:artifact-action') return null;
  const { id, text } = m;
  if (typeof id !== 'string' || typeof text !== 'string' || !id || !text) return null;
  const type = 'patch:artifact-action-answer';
  return {
    id,
    text,
    answer: (error) =>
      reply(error === null ? { type, id, ok: true } : { type, id, ok: false, error }),
  };
}

/** Whether a message from the page's own frame asks for a new link: the one it was opened by is running out. */
export const asksForLink = (message: unknown): boolean =>
  (message as { type?: unknown } | null)?.type === 'patch:artifact-relink';

/** Sends to the chat and page of an artifact's address, as one message. */
export function sendPageAsks(address: string, asks: readonly PageAsk[]): Promise<unknown> {
  const of = artifactOf(address);
  if (!of) return Promise.reject(new Error(`not an artifact's address: ${address}`));
  // Named by its last ask, so the same Send tried again is the same message.
  const { id } = asks.at(-1)!;
  return mediaApi.actOnArtifact(of.chatId, of.artifactId, { id, text: textOf(asks) });
}

export interface AskGateControls extends PageAsksShown {
  ask: (asked: PageAsk) => void;
  reachedEnd: () => void;
  send: () => void;
  discard: () => void;
}

/** The gate of the frame named by `key` as state, a new one for each; null shows no frame. */
export function useAskGate(
  key: string | null,
  on: Pick<ConstructorParameters<typeof PageAskGate>[0], 'most' | 'send' | 'failed'>,
): AskGateControls {
  const [shown, setShown] = useState(NONE);
  const latest = useRef(on);
  useEffect(() => {
    latest.current = on;
  });
  const gate = useRef<PageAskGate | null>(null);
  useEffect(() => {
    if (key === null) return;
    const g = new PageAskGate({
      most: latest.current.most,
      send: (asks) => latest.current.send(asks),
      changed: setShown,
      failed: (e) => latest.current.failed(e),
    });
    gate.current = g;
    return () => {
      g.close();
      gate.current = null;
      setShown(NONE);
    };
  }, [key]);
  const ask = useCallback((asked: PageAsk) => gate.current?.ask(asked), []);
  const reachedEnd = useCallback(() => gate.current?.reachedEnd(), []);
  const send = useCallback(() => void gate.current?.send(), []);
  const discard = useCallback(() => gate.current?.discard(), []);
  return { ...shown, ask, reachedEnd, send, discard };
}

/** The gate of the artifact's page at `address`; null shows no page. */
export function usePageAsks(address: string | null, failed: (e: Error) => void): AskGateControls {
  return useAskGate(address, {
    most: MAX_PAGE_ASKS,
    send: (asks) => sendPageAsks(address!, asks),
    failed,
  });
}
