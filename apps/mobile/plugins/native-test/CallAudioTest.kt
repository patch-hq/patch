package dev.patchhq.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CallAudioTest {
  private fun starting(vararg kinds: String): String? =
    CallAudio.chooseStarting(kinds.toList()) { it }

  @Test
  fun aCallStartsOnTheSpeakerWhenNothingElseIsConnected() {
    assertEquals("speaker", starting("earpiece", "speaker"))
  }

  @Test
  fun aCallStartsOnTheEarpieceWhenThereIsNoSpeaker() {
    assertEquals("earpiece", starting("earpiece", "other"))
  }

  @Test
  fun thePhoneIsHeldToTheEarOnTheEarpieceAndAwayOnTheSpeaker() {
    assertEquals("earpiece", CallAudio.phoneOutputFor(true, "speaker"))
    assertEquals("speaker", CallAudio.phoneOutputFor(false, "earpiece"))
  }

  @Test
  fun theHeldPositionDoesNotMoveACallOffAHeadset() {
    assertNull(CallAudio.phoneOutputFor(true, "bluetooth"))
    assertNull(CallAudio.phoneOutputFor(false, "wired"))
    assertNull(CallAudio.phoneOutputFor(true, null))
  }

  @Test
  fun aCallStartsOnAHeadsetWhenOneIsOffered() {
    assertEquals("bluetooth", starting("earpiece", "speaker", "bluetooth"))
    assertEquals("wired", starting("wired", "earpiece", "speaker"))
  }

  @Test
  fun theFirstHeadsetOfferedWinsWhateverTheNumber() {
    val offered = List(1000) { "bluetooth" }
    assertEquals(0, CallAudio.chooseStarting(offered.indices.toList()) { offered[it] })
  }

  @Test
  fun aPhoneWithNeitherLeavesTheChoiceToAndroid() {
    assertNull(starting("speaker", "other"))
    assertNull(starting())
  }
}
