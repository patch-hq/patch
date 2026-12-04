package dev.patchhq.app

/**
 * When a reply's audio starts, or comes back after the track has run dry, the
 * player holds the first chunks until [LEAD_IN_MS] of audio is in hand (or
 * [MAX_WAIT_MS] has passed, so a short tail is never held back) and only then
 * writes them. Without it each chunk plays the moment it lands, and any chunk
 * a little late leaves the track empty for a moment: small gaps that make the
 * voice sound broken up. Pure, so it is tested on the JVM.
 */
object PlaybackLeadIn {
  const val LEAD_IN_MS = 200
  const val MAX_WAIT_MS = 400L

  /** Bytes of 16-bit mono PCM at [sampleRate] that make up the lead-in. */
  fun leadInBytes(sampleRate: Int): Int = sampleRate * 2 * LEAD_IN_MS / 1000

  /**
   * Whether the track has played everything written to it, so the next audio
   * starts from empty and needs a lead-in. [headFrames] is the track's playback
   * head, which Android reports as an unsigned 32-bit count.
   */
  fun drained(headFrames: Int, writtenFrames: Long): Boolean =
    (headFrames.toLong() and 0xFFFFFFFFL) >= writtenFrames
}
