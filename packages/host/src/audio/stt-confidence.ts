// stt-confidence — rejects what Whisper makes up from silence.
//
// Whisper answers near-silence with words it saw in its training captions:
// "Thank you.", "Thanks for watching". It reports how little it believed them in
// `no_speech_prob` and `avg_logprob` on each segment of a `verbose_json`
// response, so a segment is judged on those, never on its words alone: a stock
// phrase is dropped only when the model was also unsure of it, and a real "thank
// you" said clearly gets through.

import { isStockHallucination } from './partial-filter.js';

export interface SttSegment {
  text: string;
  no_speech_prob: number;
  avg_logprob: number;
}

/** Whisper's own pair of cut-offs for "this segment is not speech". */
export const NO_SPEECH_PROB_MAX = 0.6;
export const AVG_LOGPROB_MIN = -1.0;
/** A stock phrase is held to a lower bar: either signal of doubt rejects it. */
export const STOCK_NO_SPEECH_PROB_MAX = 0.3;
export const STOCK_AVG_LOGPROB_MIN = -0.8;

export interface SegmentVerdict {
  segment: SttSegment;
  /** Why it was rejected, or undefined when it is kept. */
  reason?: string;
}

/** Why a segment is not speech, or undefined when it is. */
export function segmentRejection(s: SttSegment): string | undefined {
  if (s.no_speech_prob > NO_SPEECH_PROB_MAX && s.avg_logprob < AVG_LOGPROB_MIN) {
    return `low confidence (no_speech_prob ${s.no_speech_prob.toFixed(2)}, avg_logprob ${s.avg_logprob.toFixed(2)})`;
  }
  if (
    isStockHallucination(s.text) &&
    (s.no_speech_prob > STOCK_NO_SPEECH_PROB_MAX || s.avg_logprob < STOCK_AVG_LOGPROB_MIN)
  ) {
    return `stock phrase "${s.text.trim()}" with doubtful confidence (no_speech_prob ${s.no_speech_prob.toFixed(2)}, avg_logprob ${s.avg_logprob.toFixed(2)})`;
  }
  return undefined;
}

/** Judge every segment of a transcription. */
export function judgeSegments(segments: readonly SttSegment[]): SegmentVerdict[] {
  return segments.map((segment) => {
    const reason = segmentRejection(segment);
    return reason === undefined ? { segment } : { segment, reason };
  });
}
