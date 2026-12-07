// Reading frames that arrive at the server (spec/03 § Forward compatibility).
//
// The server is not always the newest thing on the wire. A host can update
// before the server it talks to (2026-12-06: the Mac host was a release ahead
// for 77 seconds and the server threw away 199 `chat.state` frames over one
// added field), and a phone can take an OTA the server has not restarted into.
// So the server reads like every other reader that can be older than its
// sender: an added field is ignored, an event type it does not know is skipped,
// an open-enum value it does not know passes through — each said once per
// sender, not once per frame. Anything genuinely wrong still throws
// `WireDecodeError`, and the caller refuses it as before.

import type { Logger } from 'pino';
import { decodeCompat, type WireEvent } from '@patch/wire';

/** What one sender has already been told about, so drift is logged once, not per frame. */
export class IngressReader {
  private readonly noted = new Set<string>();

  constructor(
    private readonly logger: Pick<Logger, 'info' | 'warn'>,
    /** Who the frames are from, for the log: `{hostId}` or `{surfaceId}`. */
    private readonly from: Record<string, string>,
  ) {}

  /**
   * Decode one frame. Null: an event type this server does not know (the
   * sender is newer), skipped. Throws `WireDecodeError` on a malformed frame.
   */
  read(raw: string | Buffer | ArrayBuffer | Uint8Array): WireEvent | null {
    const result = decodeCompat(raw);
    if (!result.ok) {
      this.once(`type:${result.type}`, () =>
        this.logger.warn(
          { ...this.from, type: result.type },
          'wire: skipping an event type this server does not know; the sender is newer than the server',
        ),
      );
      return null;
    }
    for (const path of result.tolerated) {
      this.once(`field:${path}`, () =>
        this.logger.info(
          { ...this.from, field: path },
          'wire: ignoring a field this server does not know; the sender is newer than the server',
        ),
      );
    }
    for (const value of result.unknownValues) {
      this.once(`value:${value}`, () =>
        this.logger.warn(
          { ...this.from, value },
          'wire: a value this server does not know; the sender is newer than the server',
        ),
      );
    }
    return result.event;
  }

  /** Run `say` the first time `key` is seen from this sender. */
  once(key: string, say: () => void): void {
    if (this.noted.has(key)) return;
    // Bounded: a sender cannot grow this without limit.
    if (this.noted.size >= 500) return;
    this.noted.add(key);
    say();
  }
}
