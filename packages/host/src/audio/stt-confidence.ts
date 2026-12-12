// stt-confidence — drops what the speech model itself says is not speech.
//
// A Whisper-family engine called with `response_format: verbose_json` reports,
// for each segment, two scores of its own:
//
// - `no_speech_prob`: the model's probability that the segment holds no speech.
//   Above the account's `sttNoSpeechThreshold` (default 0.6, OpenAI Whisper's
//   `no_speech_threshold`) the segment is dropped.
// - `avg_logprob`: the model's average confidence in the words it wrote. Below
//   the account's `sttLogprobThreshold` (default -1.0, OpenAI Whisper's
//   `logprob_threshold`) the segment is dropped.
//
// Each is checked on its own: Groq's turbo model reports `no_speech_prob` 0 for
// everything, so only the word confidence can catch a phrase it invented from
// breath or hiss. Nothing is judged by what the words say.

export interface SttSegment {
  text: string;
  no_speech_prob: number;
  avg_logprob: number;
}

/** One segment as the model scored it. */
export interface ScoredSegment {
  text: string;
  noSpeechProb: number;
  avgLogprob: number;
}

/** A verbose_json transcription answer, as far as this reads it. */
export interface VerboseTranscription {
  text?: unknown;
  segments?: unknown;
}

/** The account's two cut-offs, read per request. */
export interface SpeechThresholds {
  /** Drop a segment whose `no_speech_prob` is above this. */
  noSpeech: number;
  /** Drop a segment whose `avg_logprob` is below this. */
  logprob: number;
}

/** Why a segment was dropped: which of the model's own scores ruled it out. */
export type DropReason = 'no_speech' | 'low_confidence';

export interface SpeechRead {
  /** The words of the segments the model believed are speech. */
  text: string;
  /** Segments dropped, each with its scores and the one that dropped it. */
  rejected: Array<ScoredSegment & { reason: DropReason }>;
  /** Every segment, kept or dropped, with the model's own scores: what is logged. */
  scored: ScoredSegment[];
}

function isSegment(s: unknown): s is SttSegment {
  const seg = s as Partial<SttSegment> | null;
  return (
    typeof seg === 'object' &&
    seg !== null &&
    typeof seg.text === 'string' &&
    typeof seg.no_speech_prob === 'number' &&
    typeof seg.avg_logprob === 'number'
  );
}

function dropReason(seg: ScoredSegment, t: SpeechThresholds): DropReason | null {
  if (seg.noSpeechProb > t.noSpeech) return 'no_speech';
  if (seg.avgLogprob < t.logprob) return 'low_confidence';
  return null;
}

/**
 * The speech in a verbose_json answer. Throws when a segment lacks
 * `no_speech_prob` or `avg_logprob` rather than passing the text through unjudged.
 */
export function speechOf(
  engine: string,
  reply: VerboseTranscription,
  thresholds: SpeechThresholds,
): SpeechRead {
  if (typeof reply.text !== 'string') throw new Error(`${engine}: response missing .text`);
  // An empty transcript has no segments to judge.
  if (reply.text.trim() === '') return { text: '', rejected: [], scored: [] };
  if (!Array.isArray(reply.segments) || !reply.segments.every(isSegment)) {
    throw new Error(
      `${engine}: verbose_json response has no segments with no_speech_prob and avg_logprob`,
    );
  }
  const scored: ScoredSegment[] = reply.segments.map((seg) => ({
    text: seg.text.trim(),
    noSpeechProb: seg.no_speech_prob,
    avgLogprob: seg.avg_logprob,
  }));
  const kept: string[] = [];
  const rejected: SpeechRead['rejected'] = [];
  for (const seg of scored) {
    const reason = dropReason(seg, thresholds);
    if (reason === null) kept.push(seg.text);
    else rejected.push({ ...seg, reason });
  }
  // Nothing dropped: the model's own text, unaltered.
  if (rejected.length === 0) return { text: reply.text.trim(), rejected, scored };
  return { text: kept.join(' ').trim(), rejected, scored };
}
