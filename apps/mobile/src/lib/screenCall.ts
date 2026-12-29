// A call held by the display page on a tablet used as a screen (spec/16 §
// Screens). The page runs in this app's WebView and holds its own calls; it
// reports each change (`patch.screen.call`, @patch/wire/screen-call), and this
// puts up the same call notification and microphone foreground service any
// call on the phone has, for the call's whole life, so a screen's call is never
// running with nothing on the device showing it or able to end it. The
// notification's buttons go back to the page. The display going away with a
// call on it (Back → Stop, the app reloading) ends the call through the server;
// the process being killed does too, at the next start (callRecord.ts).
//
// The WebView's message channel is open to every frame in it, and the display
// shows pages an agent wrote. So the app hands the display page a key, in its
// own frame only (`keyScript`), and takes a report only when it carries it.

import {
  ScreenCallReport,
  ScreenFootReport,
  screenCallActionScript,
  screenCallKeyScript,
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
  /** The notification's buttons; returns an unsubscribe. */
  onAction(handler: (action: VoiceServiceAction) => void): () => void;
  /** The colour at the foot of the page, null for the display's own. */
  foot(color: string | null): void;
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
    cost: call.cost,
    line: call.line,
  };
}

const PAGE_ACTIONS: ReadonlySet<VoiceServiceAction> = new Set<ScreenCallAction>([
  'stop',
  'mute',
  'mode',
  'resume',
  'pause',
]);

export class ScreenCallHolder {
  private call: ScreenCall | null = null;
  private unsubscribe: (() => void) | null = null;

  /** `key` is this display's alone: random, and new each time the display opens. */
  constructor(
    private readonly deps: ScreenCallDeps,
    private readonly key: string,
  ) {}

  /** Run in the main frame, before the page's scripts: it hands the display page at `page` the key. */
  keyScript(page: string): string {
    return screenCallKeyScript(this.key, page);
  }

  /** A message from the page: its call, or the colour at its foot. */
  onMessage(raw: string): void {
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch (e) {
      this.deps.fail(`The screen sent a message that is not JSON: ${(e as Error).message}`);
      return;
    }
    const foot = ScreenFootReport.safeParse(json);
    if (foot.success && foot.data.key === this.key) {
      this.deps.foot(foot.data.color);
      return;
    }
    const parsed = ScreenCallReport.safeParse(json);
    if (!parsed.success) {
      this.deps.fail(`The screen's call report was malformed: ${parsed.error.issues[0]?.message}`);
      return;
    }
    if (parsed.data.key !== this.key) {
      this.deps.fail(
        "A call report without this display's key was dropped: it came from a page shown on the screen, or from a display page older than this app.",
      );
      return;
    }
    this.apply(parsed.data.call);
  }

  private apply(next: ScreenCall | null): void {
    const prev = this.call;
    this.call = next;
    const report = (what: string) => (e: Error) =>
      this.deps.fail(`The call notification could not ${what}: ${e.message}`);
    if (next === null) {
      if (prev === null) return;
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

  /** The display is going away: its notification goes with it. */
  close(): void {
    const call = this.call;
    this.call = null;
    if (call === null) return;
    this.release();
    this.deps
      .stop()
      .catch((e: Error) => this.deps.fail(`The call notification could not close: ${e.message}`));
  }
}
