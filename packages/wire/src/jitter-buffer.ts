// The adaptive jitter buffer a direct call's streamed reply plays through, on
// every surface (spec/07 § Direct calls → reply buffer). It is the standard way
// real-time audio absorbs a network that delivers unevenly (WebRTC's NetEQ):
// nobody picks its size. Each chunk's lateness is measured — how long after the
// piece's first chunk it arrived, less how far into the piece's audio it
// starts — and the buffer is the most lateness seen on the call. It starts at
// none, so a steady line plays each piece from its first chunk; a late chunk
// grows it at once, and the pieces after that start with enough queued to ride
// out the same again. A piece shorter than the buffer plays once it is whole.
//
// Pure: the surface passes its own clock and plays what it is handed.

export interface JitterBufferOptions {
  /** A piece ran out of audio mid-sentence: the listener heard a gap this long. */
  onDry?: (gapMs: number) => void;
  /** The buffer grew to this many ms, measured from a chunk that came this late. */
  onBuffer?: (bufferMs: number) => void;
}

/** One streamed piece of speech. Times and durations are in seconds. */
export interface JitterPiece<T> {
  /** A chunk `duration` long arrived at `now`: the chunks to play now, in order. */
  push(chunk: T, duration: number, now: number): T[];
  /** The whole piece is in: whatever is held plays now. */
  finish(now: number): T[];
}

export interface JitterBuffer {
  /** The buffer now, in seconds. */
  readonly seconds: number;
  /** Start a piece. The buffer carries over from piece to piece for the call's life. */
  piece<T>(): JitterPiece<T>;
}

/** One per call: what the call has measured stays with it. */
export function createJitterBuffer(opts: JitterBufferOptions = {}): JitterBuffer {
  let jitter = 0;
  return {
    get seconds() {
      return jitter;
    },
    piece<T>(): JitterPiece<T> {
      const held: T[] = [];
      let heldSeconds = 0;
      let playing = false;
      /** When everything handed out so far finishes playing. */
      let end = 0;
      /** When the piece's first chunk arrived, and how much audio has arrived since. */
      let origin: number | null = null;
      let arrived = 0;
      const release = (now: number): T[] => {
        if (held.length === 0) return [];
        end = Math.max(end, now) + heldSeconds;
        heldSeconds = 0;
        playing = true;
        return held.splice(0);
      };
      return {
        push(chunk, duration, now) {
          origin ??= now;
          const late = now - origin - arrived;
          arrived += duration;
          if (late > jitter) {
            jitter = late;
            opts.onBuffer?.(Math.round(jitter * 1000));
          }
          if (playing && end < now) {
            // Everything handed out has played: the listener is hearing silence.
            opts.onDry?.(Math.round((now - end) * 1000));
            playing = false;
          }
          if (playing) {
            end += duration;
            return [chunk];
          }
          held.push(chunk);
          heldSeconds += duration;
          return heldSeconds >= jitter ? release(now) : [];
        },
        finish: release,
      };
    },
  };
}
