// The hands-free follow-up window (spec/07 § Session modes): after Patch finishes
// speaking, an utterance within `ms` is addressed without the address word. One
// clock for every engine, and the one place the surface is told the window is
// open (`audio.follow_up`), so its countdown is the host's window and not a guess.

export interface FollowUpWindowDeps {
  /** The window in ms; 0 is off. */
  ms: number;
  /** Tell the surface: seconds the window is open for, 0 when it has closed. */
  send: (seconds: number) => void;
  now?: () => number;
}

export class FollowUpWindow {
  private readonly now: () => number;
  private speaking = false;
  private lastSpokeAt: number | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private open = false;

  /** The window in ms; 0 is off. */
  readonly ms: number;

  constructor(private readonly d: FollowUpWindowDeps) {
    this.ms = d.ms;
    this.now = d.now ?? Date.now;
  }

  /** Patch started or stopped speaking. The window opens when it stops. */
  setSpeaking(on: boolean): void {
    if (on === this.speaking) return;
    this.speaking = on;
    if (on) {
      this.close();
      return;
    }
    this.lastSpokeAt = this.now();
    if (this.d.ms <= 0) return;
    this.open = true;
    this.d.send(Math.ceil(this.d.ms / 1000));
    this.timer = setTimeout(() => this.close(), this.d.ms);
    this.timer.unref?.();
  }

  /** ms since Patch last spoke (0 while it is), or undefined if it has not spoken yet. */
  sinceSpoke(): number | undefined {
    if (this.speaking) return 0;
    return this.lastSpokeAt === undefined ? undefined : this.now() - this.lastSpokeAt;
  }

  /** Close the window: an utterance has been taken as a turn, Patch is speaking again, or the session ended. */
  close(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.open) return;
    this.open = false;
    this.d.send(0);
  }
}
