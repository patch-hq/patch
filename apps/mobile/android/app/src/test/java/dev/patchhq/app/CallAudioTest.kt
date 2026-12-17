package dev.patchhq.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CallAudioTest {
  private fun starting(vararg kinds: String): String? =
    CallAudio.chooseStarting(kinds.toList()) { it }

  @Test
  fun aCallStartsOnTheEarpieceWhenNothingElseIsConnected() {
    assertEquals("earpiece", starting("speaker", "earpiece"))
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
