package dev.patchhq.app

import android.content.Context
import android.content.Intent
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.HeadlessJsTaskService

/**
 * Sends a ring's decline to the host when no JS is running (spec/15 § Incoming
 * call): a short background task, `PatchCallDecline` (src/lib/incomingRing.ts),
 * posts the decline over REST, so the call stops ringing everywhere and the
 * agent is told even though the app never opened.
 */
class CallDeclineTaskService : HeadlessJsTaskService() {
  companion object {
    const val TASK = "PatchCallDecline"

    fun intent(ctx: Context, callId: String): Intent =
      Intent(ctx, CallDeclineTaskService::class.java).putExtra(VoiceAudioService.EXTRA_CALL_ID, callId)
  }

  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig? {
    val callId = intent?.getStringExtra(VoiceAudioService.EXTRA_CALL_ID) ?: return null
    PatchLog.i("PatchRing", "sending the decline for $callId from the background")
    return HeadlessJsTaskConfig(
      TASK,
      Arguments.createMap().apply { putString("callId", callId) },
      20_000,
      true,
    )
  }
}
