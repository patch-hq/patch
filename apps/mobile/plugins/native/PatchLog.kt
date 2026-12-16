package dev.patchhq.app

import android.content.Context
import android.util.Log
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

/**
 * The phone's developer log (spec/21 § Developer logging). Off unless the
 * account's `developerLogging` setting is on, which JS mirrors here through
 * {@link setEnabled} and which is kept so a service restarted without JS still
 * knows. On, every line goes to rolling JSON-lines files in app storage
 * (MAX_FILES x MAX_BYTES, oldest dropped) as well as logcat; off, only logcat.
 * Lines carry the chat and call set by {@link setCall} so one call can be
 * traced across the phone and the host.
 *
 * A write that fails is kept in {@link lastError} for Settings to show and sent
 * to logcat; nothing is dropped silently.
 */
object PatchLog {
  const val MAX_FILES = 5
  const val MAX_BYTES = 4L * 1024 * 1024
  private const val PREFS = "patch-log"
  private const val PREF_ENABLED = "enabled"

  private val writer = Executors.newSingleThreadExecutor { r -> Thread(r, "patch-log") }
  private var dir: File? = null
  private var prefs: android.content.SharedPreferences? = null

  @Volatile var enabled = false
    private set
  @Volatile var lastError: String? = null
    private set
  @Volatile private var chatId: String? = null
  @Volatile private var callId: String? = null

  fun init(context: Context) {
    dir = File(context.filesDir, "dev-logs").apply { mkdirs() }
    prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    enabled = prefs!!.getBoolean(PREF_ENABLED, false)
  }

  fun setEnabled(on: Boolean) {
    enabled = on
    prefs?.edit()?.putBoolean(PREF_ENABLED, on)?.apply()
  }

  fun setCall(chat: String?, call: String?) {
    chatId = chat
    callId = call
  }

  fun logDir(): File = dir ?: error("PatchLog.init was not called")

  fun d(tag: String, msg: String) = write(Log.DEBUG, "debug", tag, msg, null)
  fun i(tag: String, msg: String) = write(Log.INFO, "info", tag, msg, null)
  fun w(tag: String, msg: String) = write(Log.WARN, "warn", tag, msg, null)
  fun e(tag: String, msg: String, t: Throwable? = null) = write(Log.ERROR, "error", tag, msg, t)

  /** A line from JS: its level name, area, message and extra fields as a JSON object. */
  fun fromJs(level: String, tag: String, msg: String, fieldsJson: String?) {
    val prio = when (level) { "debug" -> Log.DEBUG; "warn" -> Log.WARN; "error" -> Log.ERROR; else -> Log.INFO }
    Log.println(prio, tag, msg)
    if (enabled) enqueue(level, tag, msg, fieldsJson?.let { JSONObject(it) }, null)
  }

  private fun write(prio: Int, level: String, tag: String, msg: String, t: Throwable?) {
    if (t != null) Log.println(prio, tag, "$msg\n${Log.getStackTraceString(t)}") else Log.println(prio, tag, msg)
    if (enabled) enqueue(level, tag, msg, null, t)
  }

  private fun enqueue(level: String, tag: String, msg: String, fields: JSONObject?, t: Throwable?) {
    val at = System.currentTimeMillis()
    val chat = chatId
    val call = callId
    val thread = Thread.currentThread().name
    writer.execute {
      try {
        val line = JSONObject()
          .put("t", at).put("level", level).put("tag", tag).put("msg", msg).put("thread", thread)
        chat?.let { line.put("chatId", it) }
        call?.let { line.put("callId", it) }
        fields?.let { line.put("fields", it) }
        t?.let { line.put("stack", Log.getStackTraceString(it)) }
        append(line.toString() + "\n")
        lastError = null
      } catch (e: Throwable) {
        lastError = "developer log write failed: ${e.message}"
        Log.e("PatchLog", lastError!!, e)
      }
    }
  }

  private fun file(n: Int) = File(logDir(), "dev.$n.jsonl")

  private fun append(text: String) {
    val current = file(0)
    if (current.length() + text.length > MAX_BYTES) rotate()
    current.appendText(text)
  }

  private fun rotate() {
    file(MAX_FILES - 1).delete()
    for (n in MAX_FILES - 2 downTo 0) {
      val f = file(n)
      if (f.exists() && !f.renameTo(file(n + 1))) error("could not rotate ${f.name}")
    }
  }

  /** Every line from `sinceMs` on, oldest first, written to `out`. Waits for queued writes first. */
  fun exportSince(sinceMs: Long, out: File): Int {
    writer.submit {}.get()
    var count = 0
    out.bufferedWriter().use { w ->
      for (n in MAX_FILES - 1 downTo 0) {
        val f = file(n)
        if (!f.exists()) continue
        f.forEachLine { line ->
          if (JSONObject(line).getLong("t") >= sinceMs) {
            w.write(line)
            w.newLine()
            count++
          }
        }
      }
    }
    return count
  }
}
