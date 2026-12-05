package dev.patchhq.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlaybackLeadInTest {
  @Test
  fun leadInIsTwoHundredMillisecondsOfAudio() {
    // 24 kHz, two bytes a sample: 0.2 s is 9,600 bytes.
    assertEquals(9600, PlaybackLeadIn.leadInBytes(24000))
  }

  @Test
  fun aTrackStillPlayingWhatWasWrittenIsNotDrained() {
    assertFalse(PlaybackLeadIn.drained(headFrames = 1000, writtenFrames = 4800))
  }

  @Test
  fun aTrackThatHasPlayedEverythingIsDrained() {
    assertTrue(PlaybackLeadIn.drained(headFrames = 4800, writtenFrames = 4800))
    assertTrue(PlaybackLeadIn.drained(headFrames = 0, writtenFrames = 0))
  }

  @Test
  fun theHeadIsReadAsUnsigned() {
    // Past 2^31 frames Android's Int head is negative; it is still a count.
    assertFalse(PlaybackLeadIn.drained(headFrames = Int.MIN_VALUE, writtenFrames = 3_000_000_000L))
  }
}
