package dev.patchhq.app

import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.service.ExpoFirebaseMessagingService

/**
 * The app's push receiver (spec/15 § Incoming call). An agent's call push rings
 * as a native incoming call, and a `call_ended` push stops that ring, both
 * without starting the app's JS. Everything else is Expo's, as before.
 */
class PatchMessagingService : ExpoFirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    val data = PushData.of(remoteMessage.data)
    when (data?.kind) {
      "call" -> {
        val ring = data.ring()
        if (ring == null) {
          PatchLog.e("PatchRing", "a call push without its call or chat; not ringing")
          return
        }
        // A call answered on its own is the app's (spec/07 § Agent-initiated voice): Expo shows it as before.
        if (data.autoAnswer) return super.onMessageReceived(remoteMessage)
        VoiceAudioService.ring(applicationContext, ring)
      }
      "call_ended" -> data.callId?.let { VoiceAudioService.endRing(applicationContext, it) }
      else -> super.onMessageReceived(remoteMessage)
    }
  }
}
