package dev.patchhq.app

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import com.facebook.react.ReactApplication

/**
 * Where Patch Voice receives a pairing code. Only its manifest declares this, behind a permission
 * Android grants to apps signed with the same key. It shows nothing and opens the app.
 */
class VoiceHandoverActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    PatchVoiceHandoverModule.received.set(intent.getStringExtra(PatchVoiceHandoverModule.EXTRA_CODE))
    (application as ReactApplication).reactHost?.currentReactContext
      ?.emitDeviceEvent(PatchVoiceHandoverModule.EVENT)
    startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    finish()
  }
}
