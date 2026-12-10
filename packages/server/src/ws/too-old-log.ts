/** A refused-too-old client redials; the log hears of each surface once a minute, not every attempt. */
const TOO_OLD_LOG_INTERVAL_MS = 60_000;

export class TooOldLog {
  private readonly loggedAt = new Map<string, number>();

  note(
    key: string,
    log: { warn(obj: object, msg: string): void },
    fields: Record<string, unknown>,
  ): void {
    const now = Date.now();
    const last = this.loggedAt.get(key);
    if (last !== undefined && now - last < TOO_OLD_LOG_INTERVAL_MS) return;
    this.loggedAt.set(key, now);
    log.warn(fields, 'hello rejected: client too old');
  }
}
