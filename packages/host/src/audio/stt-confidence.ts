// stt-confidence — drops what the speech model itself says is not speech.
//
// A Whisper-family engine called with `response_format: verbose_json` reports,
// for each segment, `no_speech_prob`: the model's own probability that the
// segment holds no speech. A segment above the account's threshold
// (`sttNoSpeechThreshold`, default 0.6 — OpenAI Whisper's `no_speech_threshold`)
// is dropped. Nothing is judged by what the words say.

export interface SttSegment {
  text: string;
  no_speech_prob: number;
  /**
   * The model's average log-probability of the segment's words: its confidence
   * in what it wrote. Read for the log only, so a phantom word that got through
   * can be told from real speech by numbers, not by what it says.
   */
  avg_logprob?: number;
}

/** One segment as the model scored it. `avgLogprob` is null when the answer did not carry it. */
export interface ScoredSegment {
  text: string;
  noSpeechProb: number;
  avgLogprob: number | null;
}

/** A verbose_json transcription answer, as far as this reads it. */
export interface VerboseTranscription {
  text?: unknown;
  segments?: unknown;
}

export interface SpeechRead {
  /** The words of the segments the model believed are speech. */
  text: string;
  /** Segments dropped, each with the probability that dropped it. */
  rejected: Array<{ text: string; noSpeechProb: number }>;
  /** Every segment, kept or dropped, with the model's own scores: what is logged. */
  scored: ScoredSegment[];
}

function isSegment(s: unknown): s is SttSegment {
  const seg = s as Partial<SttSegment> | null;
  return (
    typeof seg === 'object' &&
    seg !== null &&
    typeof seg.text === 'string' &&
    typeof seg.no_speech_prob === 'number'
  );
}

/**
 * The speech in a verbose_json answer. Throws when the answer has no segments
 * with a `no_speech_prob` rather than passing the text through unjudged.
 */
export function speechOf(
  engine: string,
  reply: VerboseTranscription,
  noSpeechThreshold: number,
): SpeechRead {
  if (typeof reply.text !== 'string') throw new Error(`${engine}: response missing .text`);
  // An empty transcript has no segments to judge.
  if (reply.text.trim() === '') return { text: '', rejected: [], scored: [] };
  if (!Array.isArray(reply.segments) || !reply.segments.every(isSegment)) {
    throw new Error(`${engine}: verbose_json response has no segments with no_speech_prob`);
  }
  const kept: string[] = [];
  const rejected: SpeechRead['rejected'] = [];
  const scored: ScoredSegment[] = reply.segments.map((seg) => ({
    text: seg.text.trim(),
    noSpeechProb: seg.no_speech_prob,
    avgLogprob: typeof seg.avg_logprob === 'number' ? seg.avg_logprob : null,
  }));
  for (const seg of reply.segments) {
    if (seg.no_speech_prob > noSpeechThreshold) {
      rejected.push({ text: seg.text.trim(), noSpeechProb: seg.no_speech_prob });
    } else {
      kept.push(seg.text.trim());
    }
  }
  // Nothing dropped: the model's own text, unaltered.
  if (rejected.length === 0) return { text: reply.text.trim(), rejected, scored };
  return { text: kept.join(' ').trim(), rejected, scored };
}
