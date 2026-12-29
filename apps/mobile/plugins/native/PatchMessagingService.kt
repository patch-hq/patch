package dev.patchhq.app

import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.service.ExpoFirebaseMessagingService

/**
 * The app's push receiver (spec/15 § Incoming call). An agent's call push wakes the
 * app's JS, which rings once the server confirms the call; a `call_ended` push stops
 * that ring. A timer's data-only push rings until the timer stops, and `timer_ended`
 * stops it (spec/16 § Timers and alarms). Everything else is Expo's.
 */
class PatchMessagingService : ExpoFirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    val data = PushData.of(remoteMessage.data)
    if (data?.kind == "call" || data?.kind == "call_ended") {
      PatchLog.i("PatchRing", "${data.kind} push: keys ${remoteMessage.data.keys.sorted()}, notification ${remoteMessage.notification != null}")
    }
    when (data?.kind) {
      "call" -> {
        // A call answered on its own is the app's (spec/07 § Agent-initiated voice): Expo shows it as before.
        if (data.autoAnswer) return super.onMessageReceived(remoteMessage)
        try {
          CallWakeTaskService.start(applicationContext)
        } catch (e: Throwable) {
          PatchLog.e("PatchRing", "Android refused to wake Patch for a call: ${e.message}", e)
        }
      }
      "call_ended" -> data.callId?.let { VoiceAudioService.endRing(applicationContext, it) }
      // A timer going off rings until it is stopped (spec/16 § Timers and alarms). A data-only
      // ring is this app's to post; an ordinary one (an older server) is Expo's, as before.
      "timer" -> {
        if (remoteMessage.notification != null) return super.onMessageReceived(remoteMessage)
        val ring = data.timerRing()
        if (ring == null) {
          PatchLog.e("PatchTimer", "a timer push without its timer; not ringing")
          return
        }
        TimerRingNotification(applicationContext).show(ring)
      }
      "timer_ended" -> data.timerId?.let { TimerRingNotification(applicationContext).end(it) }
      else -> super.onMessageReceived(remoteMessage)
    }
  }
}
