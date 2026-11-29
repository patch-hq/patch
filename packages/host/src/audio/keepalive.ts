// Keeps a provider session open while the call is up and nothing is being sent
// (a muted microphone, or host-side speech gating that forwards only speech).
// Providers close idle sessions (Gemini Live: about two minutes of client
// inactivity), and the user being quiet is never a reason to end a call
// (spec/07 § Keeping a provider session open).
//
// One timer for every provider; each provider says what its beat is.

export const KEEPALIVE_INTERVAL_MS = 30_000;

export class Keepalive {
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly beat: () => void,
    private readonly intervalMs: number = KEEPALIVE_INTERVAL_MS,
  ) {}

  start(): void {
    if (this.timer !== undefined) return;
    this.timer = setInterval(this.beat, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer === undefined) return;
    clearInterval(this.timer);
    this.timer = undefined;
  }
}
