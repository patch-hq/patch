package dev.patchhq.app

import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.util.concurrent.atomic.AtomicReference

/**
 * The pairing code the phone app hands to Patch Voice (spec/07 § Setting it up). Whoever holds the
 * code can pair with the account, so it goes to Patch Voice's VoiceHandoverActivity by name, never as a link,
 * and only when that app is signed with this one's key.
 */
class PatchVoiceHandoverModule(private val ctx: ReactApplicationContext) :
  ReactContextBaseJavaModule(ctx) {

  override fun getName(): String = "PatchVoiceHandover"

  @ReactMethod fun addListener(eventName: String) {}

  @ReactMethod fun removeListeners(count: Int) {}

  /** The phone app's half: open Patch Voice with `code`. */
  @ReactMethod
  fun send(code: String, promise: Promise) {
    refusal(ctx.packageManager.checkSignatures(ctx.packageName, VOICE_APP))?.let { (why, message) ->
      promise.reject(why, message)
      return
    }
    try {
      val activity = ctx.currentActivity ?: throw IllegalStateException("Patch is not on screen")
      activity.startActivity(
        Intent()
          .setClassName(VOICE_APP, VOICE_HANDOVER_ACTIVITY)
          .putExtra(EXTRA_CODE, code),
      )
      promise.resolve(null)
    } catch (e: ActivityNotFoundException) {
      promise.reject(MISSING, "Patch Voice is out of date", e)
    } catch (e: Exception) {
      promise.reject("handover_failed", e.message ?: e.javaClass.simpleName, e)
    }
  }

  /** Patch Voice's half: the code it was handed, once, or null. */
  @ReactMethod
  fun take(promise: Promise) {
    promise.resolve(received.getAndSet(null))
  }

  companion object {
    const val EVENT = "PatchVoiceHandover"
    const val EXTRA_CODE = "code"
    /** Patch Voice declares it, in its own repository; the class is named here, not linked. */
    private const val VOICE_HANDOVER_ACTIVITY = "dev.patchhq.app.VoiceHandoverActivity"
    private const val VOICE_APP = "dev.patchhq.voice"
    private const val MISSING = "voice_app_missing"

    /** Kept in memory: MainActivity is open to every app, so an intent to it proves nothing. */
    val received = AtomicReference<String?>(null)

    /** Why Patch Voice must not be given a code, from `PackageManager.checkSignatures`; null when it may. */
    fun refusal(signatures: Int): Pair<String, String>? =
      when (signatures) {
        PackageManager.SIGNATURE_MATCH -> null
        PackageManager.SIGNATURE_UNKNOWN_PACKAGE -> MISSING to "Patch Voice is not installed"
        else -> "voice_app_untrusted" to "The Patch Voice on this phone is not signed with this app’s key"
      }
  }
}
