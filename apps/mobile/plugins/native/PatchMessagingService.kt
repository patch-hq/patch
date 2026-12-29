package dev.patchhq.app

import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.service.ExpoFirebaseMessagingService

/**
 * The app's push receiver (spec/15 § Incoming call, spec/16 § Timers and alarms). Whoever
 * holds this phone's push token can send one, so a push about a ring starts and stops
 * nothing itself: it wakes the app's JS, which asks the server. Everything else is Expo's.
 */
class PatchMessagingService : ExpoFirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    val data = PushData.of(remoteMessage.data)
    when (data?.kind) {
      // A call answered on its own is the app's (spec/07 § Agent-initiated voice): Expo shows it as before.
      "call" -> if (data.autoAnswer) super.onMessageReceived(remoteMessage) else wake("call", null)
      // The task the call's push woke is connected until the ring ends, and hears it there.
      "call_ended" -> PatchLog.i(TAG, "call_ended push: left to the call's own record")
      "timer", "timer_ended" -> {
        // An ordinary notification (an older server) is Expo's to show.
        if (remoteMessage.notification != null) return super.onMessageReceived(remoteMessage)
        val timerId = data.timerId
        if (timerId == null) PatchLog.e(TAG, "a timer push without its timer") else wake("timer", timerId)
      }
      else -> super.onMessageReceived(remoteMessage)
    }
  }

  private fun wake(what: String, timerId: String?) {
    PatchLog.i(TAG, "$what push: waking Patch")
    try {
      RingWakeTaskService.start(applicationContext, timerId)
    } catch (e: Throwable) {
      PatchLog.e(TAG, "Android refused to wake Patch for a $what: ${e.message}", e)
    }
  }

  private companion object {
    const val TAG = "PatchRing"
  }
}
