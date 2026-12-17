package dev.patchhq.app

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Person
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.os.Bundle

/** What the call notification shows: the service's view of the call. */
data class CallState(
  val chat: String? = null,
  /** The chat's title: the caller the notification names. */
  val title: String? = null,
  /** When the call began, epoch ms: the notification's running timer counts from here. */
  val startedAt: Long = 0,
  val mode: String = "call",
  val muted: Boolean = false,
  val paused: Boolean = false,
  /** What the call has cost so far, as the app formats it; null until the host has said. */
  val cost: String? = null,
  /** What the line is doing when it is not simply live ("Connecting…", "Lost contact"); null when it is. */
  val line: String? = null,
)

/**
 * The call notification of [VoiceAudioService]: the control surface for a phone
 * the user is not looking at (spec/15 § Voice tab). Its buttons come back to the
 * service as intent actions.
 *
 * On Android 12+ it is the call as Android knows calls (CallStyle): the chat is
 * the caller, with the app's icon; the system draws the hang-up button (its own
 * label) and the status-bar call chip with the timer, which Android shows
 * whenever Patch itself is not on screen. Below that there is no CallStyle, so
 * the same call is an ordinary ongoing notification with End as its first
 * action. Either way it is titled with the chat, and the timer, the body and the
 * tap (opening the call in its chat) are the same.
 *
 * It asks to be promoted (Android 16 Live Updates): a promoted call sits at the
 * top of the lock screen and the shade, expanded, so End is there without
 * opening it. Promotion needs a content title, which is why CallStyle gets one
 * too. Public visibility keeps the lock screen showing the call and its buttons
 * when the user hides notification content there. Older Android ignores the
 * request.
 */
class CallNotification(private val ctx: Context) {
  companion object {
    const val ID = 4711
    const val CHANNEL_ID = "patch_voice_call"
    /** The channel before the call notification: low importance, so no heads-up and no call chip. */
    private const val OLD_CHANNEL_ID = "patch_voice_fg"
    private const val QUIET_GROUP = "patch_voice_call_quiet"
  }

  private val manager = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  // A call channel: high importance is what lets Android show the call chip and
  // treat this as a call, but it is made silent here — the call's own sounds
  // are played by the app, and posting must not ring or buzz.
  fun ensureChannel() {
    manager.deleteNotificationChannel(OLD_CHANNEL_ID)
    if (manager.getNotificationChannel(CHANNEL_ID) != null) return
    val channel =
      NotificationChannel(CHANNEL_ID, "Calls", NotificationManager.IMPORTANCE_HIGH).apply {
        setShowBadge(false)
        setSound(null, null)
        enableVibration(false)
      }
    manager.createNotificationChannel(channel)
  }

  /** Redraw the notification of a service that is already in the foreground. */
  fun update(state: CallState) = manager.notify(ID, build(state))

  /** Whether one of the app's screens is in front of the user right now. */
  private fun appInForeground(): Boolean {
    val info = ActivityManager.RunningAppProcessInfo()
    ActivityManager.getMyMemoryState(info)
    return info.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
  }

  private fun serviceAction(action: String, requestCode: Int): PendingIntent {
    val intent = Intent(ctx, VoiceAudioService::class.java).apply { this.action = action }
    return PendingIntent.getService(
      ctx,
      requestCode,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  fun build(state: CallState): Notification {
    val open =
      Intent(Intent.ACTION_VIEW, Uri.parse(CallNotificationText.chatLink(state.chat))).apply {
        setPackage(ctx.packageName)
        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
      }
    val contentIntent =
      PendingIntent.getActivity(
        ctx,
        0,
        open,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    val name = state.title ?: ctx.getString(ctx.applicationInfo.labelRes)
    val callStyle = CallNotificationText.usesCallStyle(Build.VERSION.SDK_INT)
    val builder =
      Notification.Builder(ctx, CHANNEL_ID)
        .setSmallIcon(ctx.applicationInfo.icon)
        .setCategory(Notification.CATEGORY_CALL)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setVisibility(Notification.VISIBILITY_PUBLIC)
        .setContentIntent(contentIntent)
        .setContentTitle(name)
        .setContentText(CallNotificationText.body(state.mode, state.paused, state.line, state.cost))
        .addExtras(Bundle().apply { putBoolean(CallNotificationText.EXTRA_REQUEST_PROMOTED_ONGOING, true) })
    // The call pops up over the screen only when the app is not already on it.
    // A lone child of a group that alerts by its summary never alerts, so it
    // never peeks, while the Calls channel keeps it a call (status bar chip).
    if (appInForeground()) {
      builder.setGroup(QUIET_GROUP).setGroupAlertBehavior(Notification.GROUP_ALERT_SUMMARY)
    }
    if (callStyle) {
      val caller =
        Person.Builder()
          .setName(name)
          .setIcon(Icon.createWithResource(ctx, ctx.applicationInfo.icon))
          .setImportant(true)
          .build()
      builder.setStyle(
        Notification.CallStyle.forOngoingCall(
          caller,
          serviceAction(VoiceAudioService.ACTION_END_FROM_NOTIFICATION, 1),
        )
      )
    }
    // The timer runs while the call does; a paused call has none to show.
    if (!state.paused && state.startedAt > 0) {
      builder.setWhen(state.startedAt).setShowWhen(true).setUsesChronometer(true)
    }
    for (action in CallNotificationText.actions(callStyle, state.paused)) {
      val (label, intentAction, requestCode) =
        when (action) {
          CallNotificationText.Action.HANG_UP ->
            Triple("End", VoiceAudioService.ACTION_END_FROM_NOTIFICATION, 1)
          CallNotificationText.Action.MUTE ->
            Triple(if (state.muted) "Unmute" else "Mute", VoiceAudioService.ACTION_MUTE, 2)
          CallNotificationText.Action.MODE ->
            Triple(
              if (state.mode == "hands-free") "Take the call" else "Hands-free",
              VoiceAudioService.ACTION_MODE,
              3,
            )
          CallNotificationText.Action.RESUME -> Triple("Resume", VoiceAudioService.ACTION_RESUME, 4)
        }
      builder.addAction(
        Notification.Action.Builder(null, label, serviceAction(intentAction, requestCode)).build()
      )
    }
    return builder.build()
  }
}
