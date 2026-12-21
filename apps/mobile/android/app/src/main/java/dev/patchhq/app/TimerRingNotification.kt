package dev.patchhq.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.media.AudioAttributes
import android.net.Uri

/** A timer going off on this phone (spec/16 § Timers and alarms). */
data class TimerRing(val timerId: String, val title: String, val body: String)

/**
 * Which timers have stopped ringing, kept apart from Android so it can be tested
 * without a device. A `timer_ended` push can overtake its ring; a timer that has
 * stopped never rings again, however late its ring arrives.
 */
class TimerRingBook(private val keep: Int = 50) {
  private val ended = LinkedHashSet<String>()

  fun shouldRing(timerId: String): Boolean = timerId !in ended

  fun end(timerId: String) {
    ended.remove(timerId)
    ended.add(timerId)
    while (ended.size > keep) ended.remove(ended.first())
  }
}

/**
 * The notification a timer rings with when it goes off on a put-away phone. It
 * is insistent, so the channel's timer sound (res/raw/patch_timer.wav) repeats
 * until the notification goes: swiped away, tapped, or taken down by a
 * `timer_ended` push when the timer is stopped anywhere else. The sound follows
 * the notification volume and Do Not Disturb, as every Patch notification does.
 */
class TimerRingNotification(private val ctx: Context) {
  companion object {
    /** The same channel the app's JS makes (src/lib/push.ts): whichever runs first makes it. */
    const val CHANNEL_ID = "patch_timer"
    private const val TAG = "patch_timer"
    private const val ID = 4713
    private const val SOUND = "patch_timer"
    private val book = TimerRingBook()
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

  fun show(ring: TimerRing) {
    if (!book.shouldRing(ring.timerId)) {
      PatchLog.i("PatchTimer", "timer ${ring.timerId} already stopped; not ringing")
      return
    }
    ensureChannel()
    val open =
      ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)
        ?: throw IllegalStateException("no launch intent for ${ctx.packageName}")
    val content =
      PendingIntent.getActivity(
        ctx,
        ring.timerId.hashCode(),
        open,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    val notification =
      Notification.Builder(ctx, CHANNEL_ID)
        .setSmallIcon(ctx.applicationInfo.icon)
        .setCategory(Notification.CATEGORY_ALARM)
        .setVisibility(Notification.VISIBILITY_PUBLIC)
        .setContentTitle(ring.title)
        .setContentText(ring.body)
        .setContentIntent(content)
        .setAutoCancel(true)
        .build()
        .apply { flags = flags or Notification.FLAG_INSISTENT }
    manager.notify("$TAG:${ring.timerId}", ID, notification)
    PatchLog.i("PatchTimer", "timer ${ring.timerId} ringing")
  }

  fun end(timerId: String) {
    book.end(timerId)
    manager.cancel("$TAG:$timerId", ID)
    PatchLog.i("PatchTimer", "timer $timerId stopped ringing")
  }
}
