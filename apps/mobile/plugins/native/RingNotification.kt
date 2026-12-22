package dev.patchhq.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Person
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build

/**
 * The notification an agent's call rings with (spec/15 § Incoming call): a
 * CallStyle incoming call naming the chat, with the agent's reason, Decline and
 * Answer, and a full-screen intent that shows [IncomingCallActivity] over the
 * lock screen. Its channel plays the agent-calling sound on the ringer, and the
 * notification is insistent, so the sound repeats until the ring ends — it
 * follows the ringer volume, silent mode and Do Not Disturb, and plays in
 * connected earbuds as a phone's ring does.
 */
class RingNotification(private val ctx: Context) {
  companion object {
    /** Android fixes a channel's sound when it is made: a new sound needs a new id. */
    const val CHANNEL_ID = "patch_agent_ringing_v2"
    /** Channels an older ring sound was fixed to, deleted so Settings lists one. */
    private val OLD_CHANNEL_IDS = listOf("patch_agent_ringing")
    /** A ring over a call this phone holds is posted apart from that call's notification. */
    const val OVER_CALL_ID = 4712
    private const val SOUND = "call_agent_calling"
  }

  private val manager = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  fun ensureChannel() {
    OLD_CHANNEL_IDS.forEach { manager.deleteNotificationChannel(it) }
    if (manager.getNotificationChannel(CHANNEL_ID) != null) return
    val sound = Uri.parse("android.resource://${ctx.packageName}/raw/$SOUND")
    val attributes =
      AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .build()
    val channel =
      NotificationChannel(CHANNEL_ID, "Agent calls", NotificationManager.IMPORTANCE_HIGH).apply {
        setSound(sound, attributes)
        enableVibration(true)
        vibrationPattern = longArrayOf(0, 600, 900, 600)
        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        setShowBadge(false)
      }
    manager.createNotificationChannel(channel)
  }

  /** Whether Android lets this app show a full-screen intent (Android 14+ asks the user). */
  fun canRingFullScreen(): Boolean =
    Build.VERSION.SDK_INT < 34 || manager.canUseFullScreenIntent()

  private fun activity(ring: Ring, action: String?, requestCode: Int): PendingIntent =
    PendingIntent.getActivity(
      ctx,
      requestCode,
      IncomingCallActivity.intent(ctx, ring, action),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

  private fun decline(ring: Ring): PendingIntent =
    PendingIntent.getService(
      ctx,
      21,
      Intent(ctx, VoiceAudioService::class.java).apply {
        action = VoiceAudioService.ACTION_DECLINE
        putExtra(VoiceAudioService.EXTRA_CALL_ID, ring.callId)
      },
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

  fun build(ring: Ring): Notification {
    ensureChannel()
    val fullScreen = activity(ring, null, 20)
    val answer = activity(ring, IncomingCallActivity.ACTION_ANSWER, 22)
    val builder =
      Notification.Builder(ctx, CHANNEL_ID)
        .setSmallIcon(ctx.applicationInfo.icon)
        .setCategory(Notification.CATEGORY_CALL)
        .setOngoing(true)
        .setVisibility(Notification.VISIBILITY_PUBLIC)
        .setContentTitle(ring.title)
        .setContentIntent(fullScreen)
        .setFullScreenIntent(fullScreen, true)
    ring.reason?.let { builder.setContentText(it) }
    if (CallNotificationText.usesCallStyle(Build.VERSION.SDK_INT)) {
      val caller =
        Person.Builder()
          .setName(ring.title)
          .setIcon(Icon.createWithResource(ctx, ctx.applicationInfo.icon))
          .setImportant(true)
          .build()
      builder.setStyle(Notification.CallStyle.forIncomingCall(caller, decline(ring), answer))
    } else {
      builder.addAction(Notification.Action.Builder(null, "Decline", decline(ring)).build())
      builder.addAction(Notification.Action.Builder(null, "Answer", answer).build())
    }
    return builder.build().apply { flags = flags or Notification.FLAG_INSISTENT }
  }

  /** A ring over a call this phone holds: posted on its own, not as the service's notification. */
  fun showOverCall(ring: Ring) = manager.notify(OVER_CALL_ID, build(ring))

  fun cancelOverCall() = manager.cancel(OVER_CALL_ID)
}
