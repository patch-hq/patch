// What script in a frame asks to put to the chat: an artifact's page (spec/14 § Artifacts — Page
// actions) or an MCP app (§ MCP Apps). It only ever asks. The page of the user's own
// agent goes by itself, grouped, and is shown outside the frame as it does. For anything else the
// user is shown exactly what would be sent, and it goes once they press Send, which they can when the
// end of it has been on screen.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MAX_QUOTE_CHARS, PageAskFirst, markHidden, type PageAskWhy } from '@patch/wire';
import { ApiError } from '../rest/request.js';
import { mediaApi } from '../rest/endpoints/media.js';
import { artifactOf } from './mediaLinks.js';

export interface PageAsk {
  id: string;
  text: string;
  /** Tells the frame what became of it: null once it is sent, otherwise why it was not. */
  answer: (error: string | null) => void;
}

/** Why the user is asked: the server's reasons, or a page that has sent so much it was stopped. */
export type AskWhy = PageAskWhy | 'busy';

/** A page or app that may not send by itself: the user is asked. */
export class AskFirst extends Error {
  override readonly name = 'AskFirst';
  constructor(
    readonly why: AskWhy,
    /** What "Always send" would allow; absent when that is not on offer. */
    readonly version?: string,
  ) {
    super(`ask first: ${why}`);
  }
}

export interface PageAsksShown {
  /** What waits for the user's press. */
  asks: readonly PageAsk[];
  /** False until the end of it has been on screen, while a change is too new to have been read, or a send is under way. */
  ready: boolean;
  why: AskWhy | null;
  /** Whether the user may let it send by itself from here on. */
  canAlways: boolean;
  /** What goes by itself in a moment. */
  waiting: readonly PageAsk[];
  /** The last message that went by itself. */
  sent: readonly PageAsk[];
}

export const NO_PAGE_ASKS: PageAsksShown = {
  asks: [],
  ready: false,
  why: null,
  canAlways: false,
  waiting: [],
  sent: [],
};
/** A frame must not be able to put words, or Send itself, under a press already on its way. */
export const PAGE_ASKS_READ_MS = 500;
/** More than this waiting is a page asking by itself. */
export const MAX_PAGE_ASKS = 20;
/** Things done close together go as one message: after this long with nothing more done, */
export const PAGE_QUIET_MS = 3_000;
/** and after this long whatever is still being done. */
export const PAGE_LONGEST_MS = 15_000;
/** How soon a message that could not be sent is tried again. */
export const PAGE_RETRY_MS = 15_000;
/** Past this many messages by itself within the window, the user is asked instead. */
export const MAX_AUTO_SENDS = 20;
export const AUTO_SENDS_WINDOW_MS = 10 * 60_000;

const STATE = '\nPage state: ';

/** What one message says: a line for each thing asked, and the page's state once, as it was last. */
export function wordsOf(asks: readonly PageAsk[]): string[] {
  let state: string | null = null;
  const lines = asks.map(({ text }) => {
    const at = text.lastIndexOf(STATE);
    if (at < 0) return text;
    state = text.slice(at + 1);
    return text.slice(0, at);
  });
  return state === null ? lines : [...lines, state];
}
const textOf = (asks: readonly PageAsk[]): string => wordsOf(asks).join('\n');

export interface AutoSend {
  /** Sends as the frame's own message; rejects with `AskFirst` when it may not. */
  send: (asks: readonly PageAsk[]) => Promise<unknown>;
  /** The user lets it send by itself from now on, or stops it. */
  allow: (version: string) => Promise<unknown>;
  stop: () => Promise<unknown>;
  quietMs: number;
}

/**
 * What one open frame has asked for and has not been answered. With `auto` it is first offered as
 * the frame's own message, grouped; where that is refused, and always without it, the user is asked.
 */
export class PageAskGate {
  private asks: readonly PageAsk[] = [];
  private sending = false;
  private endShown = false;
  private unread: ReturnType<typeof setTimeout> | null = null;
  private first: AskFirst | null = null;
  private sent: readonly PageAsk[] = [];
  private due: ReturnType<typeof setTimeout> | null = null;
  private since = 0;
  /** A message that may have arrived though its answer was lost: tried again exactly as it was. */
  private again: readonly PageAsk[] | null = null;
  private sentAt: number[] = [];
  private closed = false;

  constructor(
    private readonly on: {
      /** How many may wait at once. */
      most: number;
      send: (asks: readonly PageAsk[]) => Promise<unknown>;
      auto?: AutoSend | undefined;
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
    if (this.asks.length === 0) {
      // The page may have been vouched for since, so each time starts by offering.
      this.first = null;
      this.since = Date.now();
    }
    this.asks = next;
    if (this.offering()) this.goSoon();
    else this.unseen();
    this.changed();
  }

  /** The end of what is waiting has been on screen: said by whatever draws it. */
  reachedEnd(): void {
    if (this.endShown || this.offering()) return;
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
    await this.deliver(this.asks, this.on.send);
  }

  /** The user lets it send by itself: what is shown goes, and so does what comes after. */
  async always(): Promise<void> {
    const { auto } = this.on;
    const version = this.first?.version;
    if (!auto || version === undefined || !this.ready()) return;
    this.sending = true;
    this.changed();
    try {
      await auto.allow(version);
      this.first = null;
    } catch (e) {
      this.on.failed(e as Error);
      // The page may have changed since it was judged, so it is judged again.
      if (e instanceof ApiError && e.status === 409) this.first = null;
    }
    this.sending = false;
    if (this.closed) return;
    this.changed();
    if (this.offering()) await this.flush();
  }

  /** The user is asked before each one from now on. */
  async stop(): Promise<void> {
    try {
      await this.on.auto?.stop();
    } catch (e) {
      return this.on.failed(e as Error);
    }
    this.sent = [];
    this.changed();
    await this.flush();
  }

  /** What is waiting to go by itself goes now. */
  async flush(): Promise<void> {
    const { auto } = this.on;
    if (!auto || !this.offering() || this.sending || this.asks.length === 0) return;
    if (this.due) clearTimeout(this.due);
    this.due = null;
    const batch = this.again ?? this.asks;
    const went = await this.deliver(batch, async (asks) => {
      const now = Date.now();
      this.sentAt = this.sentAt.filter((at) => now - at < AUTO_SENDS_WINDOW_MS);
      if (this.sentAt.length >= MAX_AUTO_SENDS) throw new AskFirst('busy');
      await auto.send(asks);
      this.sentAt.push(now);
    });
    if (went) this.sent = batch;
    this.again = this.asks.includes(batch[0]!) && this.offering() ? batch : null;
    if (this.closed) return;
    if (this.offering() && this.asks.length > 0) {
      this.since = Date.now();
      if (this.again) this.due = setTimeout(() => void this.flush(), PAGE_RETRY_MS);
      else this.goSoon();
    }
    this.changed();
  }

  /** The frame is gone. What was to go by itself still goes: the user has done it. */
  close(): void {
    void this.flush();
    this.closed = true;
    for (const t of [this.unread, this.due]) if (t) clearTimeout(t);
    this.unread = this.due = null;
    if (!this.sending) this.asks = [];
  }

  private offering(): boolean {
    return this.on.auto !== undefined && this.first === null;
  }

  private goSoon(): void {
    if (this.sending || this.again) return;
    if (this.due) clearTimeout(this.due);
    const { quietMs } = this.on.auto!;
    const left = this.since + PAGE_LONGEST_MS - Date.now();
    this.due = setTimeout(() => void this.flush(), Math.max(0, Math.min(quietMs, left)));
  }

  /** What is shown for the user's press has changed: it is to be read before it can be sent. */
  private unseen(): void {
    this.endShown = false;
    if (this.unread) clearTimeout(this.unread);
    this.unread = setTimeout(() => {
      this.unread = null;
      this.changed();
    }, PAGE_ASKS_READ_MS);
  }

  private async deliver(
    batch: readonly PageAsk[],
    by: (asks: readonly PageAsk[]) => Promise<unknown>,
  ): Promise<boolean> {
    this.sending = true;
    this.changed();
    try {
      await by(batch);
      this.settle(batch, null);
      return true;
    } catch (e) {
      if (e instanceof AskFirst) {
        this.first = e;
        if (!this.closed) this.unseen();
      } else {
        // Said once: a message tried again stays on show as waiting.
        if (batch !== this.again) this.on.failed(e as Error);
        if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 429)
          this.settle(batch, e.message);
      }
      return false;
    } finally {
      this.sending = false;
      this.changed();
    }
  }

  private ready(): boolean {
    return (
      this.asks.length > 0 &&
      !this.offering() &&
      this.endShown &&
      !this.sending &&
      this.unread === null
    );
  }

  private settle(done: readonly PageAsk[], error: string | null): void {
    this.asks = this.asks.filter((a) => !done.includes(a));
    for (const a of done) a.answer(error);
  }

  private changed(): void {
    if (this.closed) return;
    const offering = this.offering();
    this.on.changed({
      asks: offering ? [] : this.asks,
      ready: this.ready(),
      why: this.first?.why ?? null,
      canAlways: this.first?.version !== undefined,
      waiting: offering ? this.asks : [],
      sent: this.sent,
    });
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

/** How the page at an artifact's address sends to its chat: as one message, by the user's press or by itself. */
export function pageSends(address: string): {
  send: (asks: readonly PageAsk[]) => Promise<unknown>;
  auto: AutoSend;
} {
  // Said when something is sent, not before: a page at any other address is still shown.
  const at = (): [chatId: string, artifactId: string] => {
    const of = artifactOf(address);
    if (!of) throw new Error(`not an artifact's address: ${address}`);
    return [of.chatId, of.artifactId];
  };
  // Named by its last ask, so the same message tried again is the same message.
  const action = (asks: readonly PageAsk[]) => ({ id: asks.at(-1)!.id, text: textOf(asks) });
  return {
    send: async (asks) => mediaApi.actOnArtifact(...at(), action(asks)),
    auto: {
      quietMs: PAGE_QUIET_MS,
      send: async (asks) => {
        try {
          await mediaApi.artifactSends(...at(), action(asks));
        } catch (e) {
          const first = PageAskFirst.safeParse(e instanceof ApiError ? e.body : null);
          throw first.success ? new AskFirst(first.data.why, first.data.version) : e;
        }
      },
      allow: async (version) => mediaApi.setArtifactSends(...at(), { on: true, version }),
      stop: async () => mediaApi.setArtifactSends(...at(), { on: false }),
    },
  };
}

export interface AskGateControls extends PageAsksShown {
  ask: (asked: PageAsk) => void;
  reachedEnd: () => void;
  send: () => void;
  discard: () => void;
  always: () => void;
  stop: () => void;
  /** What is waiting to go by itself goes now: the app is being left. */
  flush: () => void;
}

/** The gate of the frame named by `key` as state, a new one for each; null shows no frame. */
export function useAskGate(
  key: string | null,
  on: Pick<ConstructorParameters<typeof PageAskGate>[0], 'most' | 'send' | 'auto' | 'failed'>,
): AskGateControls {
  const [shown, setShown] = useState(NO_PAGE_ASKS);
  const latest = useRef(on);
  useEffect(() => {
    latest.current = on;
  });
  const gate = useRef<PageAskGate | null>(null);
  useEffect(() => {
    if (key === null) return;
    const { most, send, auto } = latest.current;
    const g = new PageAskGate({
      most,
      send,
      auto,
      changed: setShown,
      failed: (e) => latest.current.failed(e),
    });
    gate.current = g;
    return () => {
      g.close();
      gate.current = null;
      setShown(NO_PAGE_ASKS);
    };
  }, [key]);
  const ask = useCallback((asked: PageAsk) => gate.current?.ask(asked), []);
  const reachedEnd = useCallback(() => gate.current?.reachedEnd(), []);
  const send = useCallback(() => void gate.current?.send(), []);
  const discard = useCallback(() => gate.current?.discard(), []);
  const always = useCallback(() => void gate.current?.always(), []);
  const stop = useCallback(() => void gate.current?.stop(), []);
  const flush = useCallback(() => void gate.current?.flush(), []);
  return { ...shown, ask, reachedEnd, send, discard, always, stop, flush };
}

/** The gate of the artifact's page at `address`; null shows no page. */
export function usePageAsks(address: string | null, failed: (e: Error) => void): AskGateControls {
  const sends = useMemo(() => (address === null ? null : pageSends(address)), [address]);
  return useAskGate(address, {
    most: MAX_PAGE_ASKS,
    send: (asks) => sends!.send(asks),
    auto: sends?.auto,
    failed,
  });
}

/** The quiet line over a page that sends by itself; null when it has said nothing. */
export function sendsLine({ waiting, sent }: PageAsksShown): string | null {
  const n = waiting.length || sent.length;
  if (n === 0) return null;
  return `${n} ${n === 1 ? 'change' : 'changes'} ${waiting.length > 0 ? 'waiting' : 'sent'}`;
}

/** Why the user is asked, where there is something to say. */
export const ASK_WHY: Record<AskWhy, string | null> = {
  unknown: "Not known to be your agents' page",
  changed: 'Changed outside Patch',
  busy: 'This page is sending a lot',
  off: null,
};
