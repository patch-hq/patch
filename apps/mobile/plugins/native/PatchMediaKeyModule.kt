package dev.patchhq.app

import android.content.Context
import android.media.AudioManager
import android.view.KeyEvent
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * Sends a media button press (play / pause / next ...) to whatever app Android
 * currently routes media keys to, exactly as a headset button would. Needs no
 * permission. Used by the experimental phone control (src/lib/phoneControl.ts).
 */
class PatchMediaKeyModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "PatchMediaKey"

  @ReactMethod
  fun send(action: String, promise: Promise) {
    val code = when (action) {
      "play" -> KeyEvent.KEYCODE_MEDIA_PLAY
      "pause" -> KeyEvent.KEYCODE_MEDIA_PAUSE
      "toggle" -> KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
      "next" -> KeyEvent.KEYCODE_MEDIA_NEXT
      "previous" -> KeyEvent.KEYCODE_MEDIA_PREVIOUS
      "stop" -> KeyEvent.KEYCODE_MEDIA_STOP
      else -> {
        promise.reject("E_BAD_ACTION", "unknown media action: $action")
        return
      }
    }
    try {
      val audio = reactApplicationContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager
      audio.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, code))
      audio.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_UP, code))
      promise.resolve(null)
    } catch (e: Exception) {
      promise.reject("E_MEDIA_KEY", e.message, e)
    }
  }
}
