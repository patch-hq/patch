package dev.patchhq.app

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.File

/** The JS side of {@link PatchLog}: the switch, the call being traced, JS's own lines, and the export. */
class PatchLogModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  override fun getName(): String = "PatchLog"

  @ReactMethod
  fun setEnabled(on: Boolean) = PatchLog.setEnabled(on)

  @ReactMethod
  fun setCall(chatId: String?, callId: String?) = PatchLog.setCall(chatId, callId)

  @ReactMethod
  fun write(level: String, tag: String, msg: String, fieldsJson: String?) =
    PatchLog.fromJs(level, tag, msg, fieldsJson)

  @ReactMethod
  fun status(promise: Promise) {
    val map = Arguments.createMap()
    map.putBoolean("enabled", PatchLog.enabled)
    map.putString("lastError", PatchLog.lastError)
    promise.resolve(map)
  }

  /** Writes the lines since `sinceMs` to a file in the cache directory and resolves its path and line count. */
  @ReactMethod
  fun exportSince(sinceMs: Double, promise: Promise) {
    try {
      val out = File(ctx.cacheDir, "dev-log-export.jsonl")
      val lines = PatchLog.exportSince(sinceMs.toLong(), out)
      val map = Arguments.createMap()
      map.putString("path", out.absolutePath)
      map.putInt("lines", lines)
      promise.resolve(map)
    } catch (e: Throwable) {
      promise.reject("E_LOG_EXPORT", e)
    }
  }
}
