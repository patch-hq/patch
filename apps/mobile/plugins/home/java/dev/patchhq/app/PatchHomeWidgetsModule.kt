package dev.patchhq.app

import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/** JS pushes the unread list here; it is stored and the widget redrawn. */
class PatchHomeWidgetsModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  override fun getName() = "PatchHomeWidgets"

  /** `json` is an array of `{chatId, title, subtitle, state: ready|waiting|failed, at: epoch ms}`. */
  @ReactMethod
  fun setUnread(json: String, promise: Promise) {
    try {
      UnreadStore.save(ctx, json)
      UnreadWidgetProvider.refresh(ctx)
      promise.resolve(null)
    } catch (e: Exception) {
      promise.reject("home_widgets_failed", "set unread: ${e.javaClass.simpleName}: ${e.message}", e)
    }
  }
}
