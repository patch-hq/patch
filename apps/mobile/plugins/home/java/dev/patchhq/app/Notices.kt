package dev.patchhq.app

import android.app.Activity
import android.app.ActivityOptions
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.os.Build
import android.service.notification.StatusBarNotification
import androidx.core.app.NotificationManagerCompat

data class Notice(val id: String, val title: String, val text: String, val at: Long)

/**
 * The notifications showing. Android's own list says, but lags what the app has just posted or taken down; those
 * are held here until its list agrees.
 */
class NoticeList {
  private val posting = LinkedHashMap<String, Notice>()
  private val leaving = HashSet<String>()

  @Synchronized
  fun posted(notice: Notice) {
    leaving.remove(notice.id)
    posting[notice.id] = notice
  }

  @Synchronized
  fun gone(id: String) {
    posting.remove(id)
    leaving.add(id)
  }

  /** The notices to show, newest first, given what Android lists. */
  @Synchronized
  fun showing(listed: List<Notice>): List<Notice> {
    for (it in listed) {
      val mine = posting[it.id]
      if (mine?.title == it.title && mine.text == it.text) posting.remove(it.id)
    }
    leaving.retainAll(listed.map { it.id }.toSet())
    return (listed.filter { it.id !in leaving && it.id !in posting } + posting.values).sortedByDescending { it.at }
  }
}

object Notices {
  /** What Expo, and so every push, posts under; Patch's calls, timers and chip have ids of their own. */
  private const val PUSH_ID = 0
  private val list = NoticeList()

  private fun listed(context: Context): List<StatusBarNotification> =
    NotificationManagerCompat.from(context).activeNotifications.filter {
      it.id == PUSH_ID && it.tag != null && it.notification.flags and Notification.FLAG_GROUP_SUMMARY == 0
    }

  private fun noticeOf(id: String, notification: Notification, at: Long): Notice {
    fun said(key: String) = notification.extras.getCharSequence(key)?.toString().orEmpty()
    return Notice(id, said(Notification.EXTRA_TITLE), said(Notification.EXTRA_TEXT), at)
  }

  fun showing(context: Context): List<Notice> =
    list.showing(listed(context).map { noticeOf(it.tag, it.notification, it.postTime) })

  fun posted(context: Context, id: String, notification: Notification) {
    if (!allowed(context, notification)) return
    list.posted(noticeOf(id, notification, System.currentTimeMillis()))
    redraw(context)
  }

  private fun allowed(context: Context, notification: Notification): Boolean {
    val manager = NotificationManagerCompat.from(context)
    if (!manager.areNotificationsEnabled()) return false
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true
    val channel = manager.getNotificationChannel(notification.channelId)
    return channel != null && channel.importance != NotificationManager.IMPORTANCE_NONE
  }

  fun gone(context: Context, ids: Collection<String>) {
    ids.forEach(list::gone)
    redraw(context)
  }

  fun redraw(context: Context) = HomeWidgets.redraw(context, NotificationsWidgetProvider())

  /** What tapping the notification itself does. One that has just gone is taken off the widget. */
  fun open(activity: Activity, id: String) {
    val options = ActivityOptions.makeBasic()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      options.setPendingIntentBackgroundActivityStartMode(ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED)
    }
    listed(activity).find { it.tag == id }?.notification?.contentIntent
      ?.send(activity, 0, null, null, null, null, options.toBundle())
    NotificationManagerCompat.from(activity).cancel(id, PUSH_ID)
    gone(activity, listOf(id))
  }
}
