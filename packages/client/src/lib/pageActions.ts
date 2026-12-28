// What is done on an artifact's page (spec/14 § Artifacts — Page actions). The page runs script the
// surface cannot vouch for, so it only asks: the surface shows the user exactly what would be sent,
// on a control outside the page, and sends it with its own credential once they press Send.

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../rest/request.js';
import { mediaApi } from '../rest/endpoints/media.js';
import { artifactOf } from './mediaLinks.js';

export interface PageAction {
  id: string;
  /** When it was done, by the page's own clock, with its offset. */
  at: string;
  text: string;
}

/** What the page is told of an action it asked for. */
export type PageActionAnswer = { type: 'patch:artifact-action-answer'; id: string } & (
  | { ok: true }
  | { ok: false; error: string }
);

export interface PageActionsAsked {
  actions: readonly PageAction[];
  /** False while a change is too new to have been read, or a send is under way. */
  ready: boolean;
}

const NONE: PageActionsAsked = { actions: [], ready: false };
/** A page must not be able to change the words under a press of Send already on its way. */
export const PAGE_ACTIONS_READ_MS = 500;
/** More than this waiting is a page asking by itself. */
const MAX_ASKED = 20;
const MAX_CHARS = 4000;

const str = (v: unknown): v is string => typeof v === 'string' && v !== '';

function actionIn(message: unknown): PageAction | null {
  const m = message as ({ type?: unknown } & Record<keyof PageAction, unknown>) | null;
  if (typeof m !== 'object' || m?.type !== 'patch:artifact-action') return null;
  if (!str(m.id) || !str(m.at) || !str(m.text)) return null;
  return { id: m.id, at: m.at, text: m.text };
}

/** The actions one open page has asked for and the user has not yet answered. */
export class PageActionsGate {
  private actions: PageAction[] = [];
  private sending = false;
  private unread: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly on: {
      send: (action: PageAction) => Promise<unknown>;
      reply: (answer: PageActionAnswer) => void;
      changed: (asked: PageActionsAsked) => void;
      failed: (e: Error) => void;
    },
  ) {}

  /** Takes a message already known to come from the page's own frame; anything else it says is ignored. */
  receive(message: unknown): void {
    const action = actionIn(message);
    if (!action || this.actions.some((a) => a.id === action.id)) return;
    if (this.actions.length >= MAX_ASKED) {
      this.refuse(action, 'Too many actions are waiting to be sent.');
      return;
    }
    if (action.text.length > MAX_CHARS) {
      this.refuse(action, `An action is over ${MAX_CHARS} characters.`);
      return;
    }
    this.actions = [...this.actions, action];
    if (this.unread) clearTimeout(this.unread);
    this.unread = setTimeout(() => {
      this.unread = null;
      this.changed();
    }, PAGE_ACTIONS_READ_MS);
    this.changed();
  }

  discard(): void {
    if (this.sending) return;
    const dropped = this.actions;
    this.actions = [];
    for (const a of dropped) this.refuse(a, 'It was not sent.');
    this.changed();
  }

  /** Sends what is shown, in order. What the server did not take stays, unless it refused it. */
  async send(): Promise<void> {
    if (!this.ready()) return;
    this.sending = true;
    this.changed();
    try {
      for (const action of this.actions.slice()) {
        try {
          await this.on.send(action);
          this.drop(action);
          this.on.reply({ type: 'patch:artifact-action-answer', id: action.id, ok: true });
        } catch (e) {
          this.on.failed(e as Error);
          const refused =
            e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 429;
          if (!refused) return;
          this.drop(action);
          this.refuse(action, e.message);
        }
      }
    } finally {
      this.sending = false;
      this.changed();
    }
  }

  close(): void {
    if (this.unread) clearTimeout(this.unread);
    this.unread = null;
    this.actions = [];
  }

  private ready(): boolean {
    return this.actions.length > 0 && !this.sending && this.unread === null;
  }

  private drop(action: PageAction): void {
    this.actions = this.actions.filter((a) => a !== action);
  }

  private refuse(action: PageAction, error: string): void {
    this.on.reply({ type: 'patch:artifact-action-answer', id: action.id, ok: false, error });
  }

  private changed(): void {
    this.on.changed({ actions: this.actions, ready: this.ready() });
  }
}

/** Sends to the chat and page of an artifact's address. */
export function sendPageAction(address: string, action: PageAction): Promise<unknown> {
  const of = artifactOf(address);
  if (!of) return Promise.reject(new Error(`not an artifact's address: ${address}`));
  return mediaApi.actOnArtifact(of.chatId, of.artifactId, action);
}

/** The gate of the page at `address` as state; null shows no page. */
export function usePageActions(
  address: string | null,
  on: { reply: (answer: PageActionAnswer) => void; failed: (e: Error) => void },
): PageActionsAsked & {
  receive: (message: unknown) => void;
  send: () => void;
  discard: () => void;
} {
  const [asked, setAsked] = useState(NONE);
  const latest = useRef(on);
  useEffect(() => {
    latest.current = on;
  });
  const gate = useRef<PageActionsGate | null>(null);
  useEffect(() => {
    if (address === null) return;
    const g = new PageActionsGate({
      send: (action) => sendPageAction(address, action),
      reply: (answer) => latest.current.reply(answer),
      changed: setAsked,
      failed: (e) => latest.current.failed(e),
    });
    gate.current = g;
    return () => {
      g.close();
      gate.current = null;
      setAsked(NONE);
    };
  }, [address]);
  const receive = useCallback((message: unknown) => gate.current?.receive(message), []);
  const send = useCallback(() => void gate.current?.send(), []);
  const discard = useCallback(() => gate.current?.discard(), []);
  return { ...asked, receive, send, discard };
}
