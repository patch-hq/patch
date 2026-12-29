package dev.patchhq.app

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.lang.ref.WeakReference

/**
 * Bridges Android's share sheet into JS: ACTION_SEND (text, or one image /
 * file of any type) and ACTION_SEND_MULTIPLE (several images / files).
 *
 * expo-linking only resolves ACTION_VIEW intents carrying a data URI
 * (src/lib/deepLink.ts) — a share intent carries its payload in extras, not a
 * URI, so it never reaches the JS deep-link resolver on its own. This module
 * hands the share to JS two ways: a cold start (app launched BY the share
 * sheet) reads it off the launching Activity's own intent (getInitialShare);
 * a share arriving while Patch is already running lands in
 * MainActivity.onNewIntent (singleTask launch mode — see
 * plugins/withShareIntent.js), which calls notifyNewIntent below to re-emit
 * it as a PatchShareReceived event.
 *
 * Payload: `{ text?, files: [{ uri, name, mimeType }], errors: [string] }`.
 *
 * Every shared stream is copied in (IncomingFile.kt) before JS sees it. One that
 * cannot be is reported in `errors` by name, never silently dropped (NO FALLBACK).
 */
class PatchShareModule(private val ctx: ReactApplicationContext) :
  ReactContextBaseJavaModule(ctx) {

  companion object {
    const val EVENT = "PatchShareReceived"
    private var instance: WeakReference<PatchShareModule>? = null
    /**
     * What the last share handed to JS was. Android gives a recreated activity (the system reclaimed it while the
     * camera or a file picker was in front) the intent it was first launched with, whatever setIntent said since, so
     * a share handed over once would be read again; one that matches this is not handed over a second time.
     */
    @Volatile private var handedOver: String? = null

    /** Called from MainActivity.onNewIntent — see plugins/withShareIntent.js. */
    fun notifyNewIntent(intent: Intent) {
      instance?.get()?.emitIfShare(intent)
    }
  }

  init {
    instance = WeakReference(this)
  }

  override fun getName(): String = "PatchShare"

  // RN NativeEventEmitter compliance (same as PatchVoiceMicModule) — silences
  // the "new NativeEventEmitter() called with a non-null argument without
  // addListener" warning.
  @ReactMethod fun addListener(eventName: String) {}

  @ReactMethod fun removeListeners(count: Int) {}

  /** The share at COLD START (Patch launched via the share sheet), or null. A share is handed over once. */
  @ReactMethod
  fun getInitialShare(promise: Promise) {
    val activity: Activity? = ctx.currentActivity
    try {
      val intent = activity?.intent
      // An activity brought back from the recents list is given the intent it was first launched with.
      val again = intent != null &&
        (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0 ||
          fingerprint(intent) == handedOver)
      val map = if (again) null else shareMapFromIntent(intent)
      if (map != null && intent != null) {
        handedOver = fingerprint(intent)
        activity?.intent = Intent()
      }
      promise.resolve(map)
    } catch (e: Throwable) {
      promise.reject("share_read_failed", e.message ?: e.javaClass.simpleName, e)
    }
  }

  private fun emitIfShare(intent: Intent) {
    if (!isShare(intent)) return
    // onNewIntent runs on the UI thread; copying a video there would freeze it.
    Thread {
      val map: WritableMap = (try {
        shareMapFromIntent(intent)
      } catch (e: Throwable) {
        Arguments.createMap().apply {
          putArray("files", Arguments.createArray())
          putArray(
            "errors",
            Arguments.createArray().apply {
              pushString("could not read the share: ${e.message ?: e.javaClass.simpleName}")
            },
          )
        }
      }) ?: return@Thread
      handedOver = fingerprint(intent)
      ctx.currentActivity?.let { if (it.intent === intent) it.intent = Intent() }
      try {
        ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit(EVENT, map)
      } catch (_: Throwable) {
        // React instance torn down between the share arriving and us emitting —
        // nothing to deliver to.
      }
    }.start()
  }

  private fun fingerprint(intent: Intent): String =
    listOf(
      intent.action,
      intent.type,
      intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString(),
      streamUris(intent).joinToString(","),
    ).joinToString("|")

  private fun isShare(intent: Intent?): Boolean =
    intent != null &&
      (intent.action == Intent.ACTION_SEND || intent.action == Intent.ACTION_SEND_MULTIPLE)

  private fun shareMapFromIntent(intent: Intent?): WritableMap? {
    if (intent == null || !isShare(intent)) return null
    val map = Arguments.createMap()
    intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.let { map.putString("text", it) }
    val files = Arguments.createArray()
    val errors = Arguments.createArray()
    for (uri in streamUris(intent)) {
      try {
        files.pushMap(copyIn(uri, intent.type))
      } catch (e: Throwable) {
        errors.pushString(e.message ?: e.javaClass.simpleName)
      }
    }
    map.putArray("files", files)
    map.putArray("errors", errors)
    return map
  }

  @Suppress("DEPRECATION")
  private fun streamUris(intent: Intent): List<Uri> {
    val out = mutableListOf<Uri>()
    if (intent.action == Intent.ACTION_SEND_MULTIPLE) {
      val list: List<Uri>? =
        if (Build.VERSION.SDK_INT >= 33) {
          intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
        } else {
          intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM)
        }
      list?.let { out.addAll(it) }
    } else {
      val one: Uri? =
        if (Build.VERSION.SDK_INT >= 33) {
          intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        } else {
          intent.getParcelableExtra(Intent.EXTRA_STREAM)
        }
      one?.let { out.add(it) }
    }
    // Some senders put the streams on ClipData only (it is what carries the
    // read grant). Read them from there when the extra is empty.
    if (out.isEmpty()) {
      val clip = intent.clipData
      if (clip != null) {
        for (i in 0 until clip.itemCount) clip.getItemAt(i).uri?.let { out.add(it) }
      }
    }
    return out
  }

  private fun copyIn(uri: Uri, intentType: String?): WritableMap {
    val copy = IncomingFile.copy(ctx, uri, uri.lastPathSegment ?: "shared")
    // The provider's own type first; the intent's type only when it names one
    // concrete type (a multi-share of mixed files says `*/*`); otherwise the
    // honest "unknown binary".
    return copy.toMap(
      ctx.contentResolver.getType(uri)
        ?: intentType?.takeIf { !it.contains('*') }
        ?: "application/octet-stream",
    )
  }
}
