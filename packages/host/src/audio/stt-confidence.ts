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
  if (reply.text.trim() === '') return { text: '', rejected: [] };
  if (!Array.isArray(reply.segments) || !reply.segments.every(isSegment)) {
    throw new Error(`${engine}: verbose_json response has no segments with no_speech_prob`);
  }
  const kept: string[] = [];
  const rejected: SpeechRead['rejected'] = [];
  for (const seg of reply.segments) {
    if (seg.no_speech_prob > noSpeechThreshold) {
      rejected.push({ text: seg.text.trim(), noSpeechProb: seg.no_speech_prob });
    } else {
      kept.push(seg.text.trim());
    }
  }
  // Nothing dropped: the model's own text, unaltered.
  if (rejected.length === 0) return { text: reply.text.trim(), rejected };
  return { text: kept.join(' ').trim(), rejected };
}
