package dev.patchhq.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.media.AudioAttributes
import android.net.Uri

/**
 * The notification a timer rings with when it goes off on a put-away phone (spec/16 §
 * Timers and alarms). It is insistent, so the channel's timer sound
 * (res/raw/patch_timer.wav) repeats until the notification goes: swiped away, tapped, or
 * taken down by [end]. The app's JS calls both, from the server's own list of timers
 * (src/lib/ringWake.ts). The sound follows the notification volume and Do Not Disturb,
 * as every Patch notification does.
 */
class TimerRingNotification(private val ctx: Context) {
  companion object {
    /** The same channel the app's JS makes (src/lib/push.ts): whichever runs first makes it. */
    const val CHANNEL_ID = "patch_timer"
    private const val TAG = "patch_timer"
    private const val ID = 4713
    private const val SOUND = "patch_timer"
  }

  private val manager = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  private fun ensureChannel() {
    if (manager.getNotificationChannel(CHANNEL_ID) != null) return
    val sound = Uri.parse("android.resource://${ctx.packageName}/raw/$SOUND")
    val attributes =
      AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_NOTIFICATION)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .build()
    val channel =
      NotificationChannel(CHANNEL_ID, "Timers", NotificationManager.IMPORTANCE_HIGH).apply {
        setSound(sound, attributes)
        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
      }
    manager.createNotificationChannel(channel)
  }

  fun show(timerId: String, title: String, body: String) {
    ensureChannel()
    val open =
      ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)
        ?: throw IllegalStateException("no launch intent for ${ctx.packageName}")
    val content =
      PendingIntent.getActivity(
        ctx,
        timerId.hashCode(),
        open,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    val notification =
      Notification.Builder(ctx, CHANNEL_ID)
        .setSmallIcon(ctx.applicationInfo.icon)
        .setCategory(Notification.CATEGORY_ALARM)
        .setVisibility(Notification.VISIBILITY_PUBLIC)
        .setContentTitle(title)
        .setContentText(body)
        .setContentIntent(content)
        .setAutoCancel(true)
        .build()
        .apply { flags = flags or Notification.FLAG_INSISTENT }
    manager.notify("$TAG:$timerId", ID, notification)
    PatchLog.i("PatchTimer", "timer $timerId ringing")
  }

  fun end(timerId: String) {
    manager.cancel("$TAG:$timerId", ID)
    PatchLog.i("PatchTimer", "timer $timerId stopped ringing")
  }
}
