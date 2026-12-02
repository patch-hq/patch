// A call held by the display page on a tablet used as a screen (spec/16 §
// Screens). The page runs in this app's WebView and holds its own calls; it
// reports each change (`patch.screen.call`, @patch/wire/screen-call), and this
// puts up the same call notification and microphone foreground service any
// call on the phone has, for the call's whole life, so a screen's call is never
// running with nothing on the device showing it or able to end it. The
// notification's buttons go back to the page. The display going away with a
// call on it (Back → Stop, the app reloading) ends the call through the server;
// the process being killed does too, at the next start (callRecord.ts).

import {
  ScreenCallReport,
  screenCallActionScript,
  type ScreenCall,
  type ScreenCallAction,
} from '@patch/wire/screen-call';
import type { VoiceServiceAction, VoiceServiceState } from './voiceAudioService';

export interface ScreenCallDeps {
  start(chatId: string, state: VoiceServiceState): Promise<void>;
  update(chatId: string, state: VoiceServiceState): Promise<void>;
  stop(): Promise<void>;
  /** Run a script in the page. */
  inject(script: string): void;
  /** End a session on its host through the server (callEnds). */
  endSession(chatId: string, sessionId: string): void;
  /**
   * Keep the session on disk until the server confirms its end (callRecord), so a
   * display killed with a call on it has the call ended when the app next starts.
   */
  remember(chatId: string, sessionId: string): void;
  /** The page ended the call itself: nothing is left to end at the next start. */
  forget(sessionId: string): void;
  /** The notification's buttons; returns an unsubscribe. */
  onAction(handler: (action: VoiceServiceAction) => void): () => void;
  /** Said where the user sees it. */
  fail(message: string): void;
}

function serviceState(call: ScreenCall): VoiceServiceState {
  return {
    title: call.title,
    startedAt: call.startedAt,
    mode: call.mode,
    muted: call.muted,
    paused: call.paused,
    transientFocus: false,
    cost: call.cost,
    line: call.line,
  };
}

const PAGE_ACTIONS: ReadonlySet<VoiceServiceAction> = new Set<ScreenCallAction>([
  'stop',
  'mute',
  'mode',
  'resume',
]);

export class ScreenCallHolder {
  private call: ScreenCall | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor(private readonly deps: ScreenCallDeps) {}

  /** A message from the page: the page sends nothing but its call. */
  onMessage(raw: string): void {
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch (e) {
      this.deps.fail(`The screen sent a message that is not JSON: ${(e as Error).message}`);
      return;
    }
    const parsed = ScreenCallReport.safeParse(json);
    if (!parsed.success) {
      this.deps.fail(`The screen's call report was malformed: ${parsed.error.issues[0]?.message}`);
      return;
    }
    this.apply(parsed.data.call);
  }

  private apply(next: ScreenCall | null): void {
    const prev = this.call;
    this.call = next;
    if (next?.sessionId) this.deps.remember(next.chatId, next.sessionId);
    const report = (what: string) => (e: Error) =>
      this.deps.fail(`The call notification could not ${what}: ${e.message}`);
    if (next === null) {
      if (prev === null) return;
      if (prev.sessionId !== null) this.deps.forget(prev.sessionId);
      this.release();
      this.deps.stop().catch(report('close'));
      return;
    }
    if (prev === null) {
      this.unsubscribe = this.deps.onAction((action) => {
        // Headphones coming and going pause a phone call; a screen's call is the page's.
        if (PAGE_ACTIONS.has(action))
          this.deps.inject(screenCallActionScript(action as ScreenCallAction));
      });
      this.deps.start(next.chatId, serviceState(next)).catch(report('open'));
      return;
    }
    this.deps.update(next.chatId, serviceState(next)).catch(report('update'));
  }

  private release(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  /** The display is going away: a call still on it ends, and its notification goes. */
  close(): void {
    const call = this.call;
    this.call = null;
    if (call === null) return;
    this.release();
    if (call.sessionId !== null) this.deps.endSession(call.chatId, call.sessionId);
    this.deps
      .stop()
      .catch((e: Error) => this.deps.fail(`The call notification could not close: ${e.message}`));
  }
}
