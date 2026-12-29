package dev.patchhq.app

import android.content.pm.PackageManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class VoiceHandoverTest {
  private fun refusal(signatures: Int) = PatchVoiceHandoverModule.refusal(signatures)?.first

  @Test
  fun aPairingCodeGoesOnlyToAnAppSignedWithOurKey() {
    assertNull(refusal(PackageManager.SIGNATURE_MATCH))
    assertEquals("voice_app_missing", refusal(PackageManager.SIGNATURE_UNKNOWN_PACKAGE))
    for (other in listOf(
      PackageManager.SIGNATURE_NO_MATCH,
      PackageManager.SIGNATURE_FIRST_NOT_SIGNED,
      PackageManager.SIGNATURE_SECOND_NOT_SIGNED,
      PackageManager.SIGNATURE_NEITHER_SIGNED,
    )) assertEquals("voice_app_untrusted", refusal(other))
  }
}
