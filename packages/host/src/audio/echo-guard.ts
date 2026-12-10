// echo-guard — drops a transcript that is the agent's own voice coming back.
//
// A surface cancels its speaker's echo at the OS (spec/07 § Barge-in), but a
// cancellation that is imperfect (a laptop speaker at volume, a headset that
// leaks) leaves the agent's words in the mic, and STT transcribes them as a user
// turn. The VAD cannot tell, so the guard works on the words: a final transcript
// that closely matches a run of what the agent said in the last moments is its
// echo. It never touches the audio, so barge-in is unchanged.

/** How long after an agent sentence began a matching transcript still counts as its echo. */
export const ECHO_WINDOW_MS = 45_000;
/** A transcript shorter than this is never judged an echo: "yes" and "okay" are real answers. */
export const ECHO_MIN_WORDS = 3;
/** The share of a transcript's words that must follow the agent's words, in order, to be an echo. */
export const ECHO_MIN_MATCH = 0.8;

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 0);
}

/** Length of the longest common subsequence of two word lists. */
function lcs(a: string[], b: string[]): number {
  let prev = new Array<number>(b.length + 1).fill(0);
  for (const x of a) {
    const cur = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      cur[j] = x === b[j - 1] ? prev[j - 1]! + 1 : Math.max(prev[j]!, cur[j - 1]!);
    }
    prev = cur;
  }
  return prev[b.length]!;
}

export class EchoGuard {
  private spoken: { at: number; words: string[] }[] = [];

  /** The agent is about to say `text`. */
  noteSpoken(text: string, now = Date.now()): void {
    const w = words(text);
    if (w.length === 0) return;
    this.spoken.push({ at: now, words: w });
    this.spoken = this.spoken.filter((s) => now - s.at <= ECHO_WINDOW_MS);
  }

  /** Whether `transcript` is the agent's own recent speech heard back. */
  isEcho(transcript: string, now = Date.now()): boolean {
    const t = words(transcript);
    if (t.length < ECHO_MIN_WORDS) return false;
    const recent = this.spoken.filter((s) => now - s.at <= ECHO_WINDOW_MS).flatMap((s) => s.words);
    if (recent.length === 0) return false;
    // A window a little wider than the transcript, so a word STT added or lost still fits,
    // but words scattered through a long reply do not add up to a match.
    const span = t.length + 2;
    for (let i = 0; i + 1 <= Math.max(1, recent.length - span + 1); i++) {
      if (lcs(t, recent.slice(i, i + span)) / t.length >= ECHO_MIN_MATCH) return true;
    }
    return false;
  }
}
