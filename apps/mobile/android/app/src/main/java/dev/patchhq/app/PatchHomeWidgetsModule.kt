package dev.patchhq.app

import android.app.Application
import com.facebook.react.ReactApplication
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.util.concurrent.atomic.AtomicBoolean

/** JS hands the widgets their chats here, and says how an answer it was sending ended. */
class PatchHomeWidgetsModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  override fun getName() = "PatchHomeWidgets"

  /** `json` is what src/lib/ready/homeWidgets.ts makes and [HomeFeed.parse] reads. */
  @ReactMethod
  fun setChats(json: String, promise: Promise) {
    try {
      HomeStore.save(ctx, json)
      HomeWidgets.redrawChats(ctx)
      promise.resolve(null)
    } catch (e: Exception) {
      promise.reject("home_widgets_failed", "set chats: ${e.javaClass.simpleName}: ${e.message}", e)
    }
  }

  @ReactMethod
  fun actionSettled(actionId: String, result: String, promise: Promise) {
    HomeActions.settle(actionId, Delivery.valueOf(result.uppercase()))
    promise.resolve(null)
  }

  /** Whether the New chat widget's mic was tapped since this was last asked. */
  @ReactMethod
  fun takeVoiceChat(promise: Promise) = promise.resolve(voiceChat.getAndSet(false))

  // The event emitter calls these; the events themselves need no bookkeeping.
  @ReactMethod fun addListener(event: String) = Unit

  @ReactMethod fun removeListeners(count: Int) = Unit

  companion object {
    private const val VOICE_CHAT_EVENT = "PatchHomeVoiceChat"
    private val voiceChat = AtomicBoolean()

    fun voiceChatTapped(application: Application) {
      voiceChat.set(true)
      (application as ReactApplication).reactHost?.currentReactContext?.emitDeviceEvent(VOICE_CHAT_EVENT)
    }
  }
}
