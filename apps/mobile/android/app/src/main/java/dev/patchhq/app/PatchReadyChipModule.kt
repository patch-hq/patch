package dev.patchhq.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * The "N ready" chip in the status bar (spec/15 § Ready chip): one ongoing
 * notification asking to be a Live Update (Android 16), whose short critical
 * text is the chip's words. JS decides what it says and when it goes
 * (src/lib/ready/readyChip.ts); this only draws it.
 *
 * The app compiles against API 35, so `setShortCriticalText` (API 36) is
 * called by name. On Android 16+ a missing method is an error, not a quiet
 * chip-less notification: show() rejects.
 */
class PatchReadyChipModule(private val ctx: ReactApplicationContext) :
  ReactContextBaseJavaModule(ctx) {

  companion object {
    const val CHANNEL_ID = "patch_ready"
    const val NOTIFICATION_ID = 0x5245_4459 // "REDY"
    private const val API_LIVE_UPDATES = 36
  }

  override fun getName(): String = "PatchReadyChip"

  private fun manager(): NotificationManager =
    ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  private fun ensureChannel(mgr: NotificationManager) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    if (mgr.getNotificationChannel(CHANNEL_ID) != null) return
    // Low: no sound, no heads-up. The chat's own notification already alerted.
    val ch = NotificationChannel(CHANNEL_ID, "Ready chats", NotificationManager.IMPORTANCE_LOW)
    ch.description = "The count of chats ready for you, as a chip in the status bar"
    ch.setShowBadge(false)
    mgr.createNotificationChannel(ch)
  }

  /**
   * Draw or update the chip. Resolves `{ promoted }`: whether Android will show
   * it as a chip (false below Android 16, or when the user has turned Live
   * Updates off for Patch).
   */
  @ReactMethod
  fun show(chip: String, title: String, text: String, link: String, promise: Promise) {
    try {
      val mgr = manager()
      ensureChannel(mgr)
      val open =
        Intent(Intent.ACTION_VIEW, Uri.parse(link)).apply {
          setPackage(ctx.packageName)
          flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
      val pending =
        PendingIntent.getActivity(
          ctx,
          NOTIFICATION_ID,
          open,
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
      @Suppress("DEPRECATION")
      val builder =
        (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(ctx, CHANNEL_ID)
        else Notification.Builder(ctx))
          .setSmallIcon(ctx.applicationInfo.icon)
          .setContentTitle(title)
          .setContentText(text)
          .setStyle(Notification.BigTextStyle().bigText(text))
          .setContentIntent(pending)
          .setOngoing(true)
          .setOnlyAlertOnce(true)
          .setShowWhen(false)
          .setCategory(Notification.CATEGORY_STATUS)
          .setVisibility(Notification.VISIBILITY_PUBLIC)
          .addExtras(
            Bundle().apply { putBoolean(CallNotificationText.EXTRA_REQUEST_PROMOTED_ONGOING, true) },
          )
      if (Build.VERSION.SDK_INT >= API_LIVE_UPDATES) {
        Notification.Builder::class.java
          .getMethod("setShortCriticalText", String::class.java)
          .invoke(builder, chip)
      }
      mgr.notify(NOTIFICATION_ID, builder.build())
      val out = Arguments.createMap()
      out.putBoolean("promoted", canPromote(mgr))
      promise.resolve(out)
    } catch (e: Exception) {
      promise.reject("ready_chip_failed", "ready chip: ${e.javaClass.simpleName}: ${e.message}", e)
    }
  }

  @ReactMethod
  fun clear(promise: Promise) {
    try {
      manager().cancel(NOTIFICATION_ID)
      promise.resolve(null)
    } catch (e: Exception) {
      promise.reject("ready_chip_failed", "ready chip: ${e.message}", e)
    }
  }

  private fun canPromote(mgr: NotificationManager): Boolean {
    if (Build.VERSION.SDK_INT < API_LIVE_UPDATES) return false
    return NotificationManager::class.java.getMethod("canPostPromotedNotifications").invoke(mgr)
      as Boolean
  }
}
