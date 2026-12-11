package dev.patchhq.app

import android.content.Context
import androidx.annotation.ColorRes
import org.json.JSONArray

/** The unread list JS last pushed (PatchHomeWidgets.setUnread), kept for the widget to read. */
object UnreadStore {
  enum class State(@ColorRes val color: Int) {
    READY(R.color.status_ready),
    WAITING(R.color.status_waiting),
    FAILED(R.color.status_failed),
  }

  data class Row(val chatId: String, val title: String, val subtitle: String, val state: State, val at: Long)

  private const val PREFS = "patch_home_widgets"
  private const val KEY = "unread"

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  private fun parse(json: String): List<Row> {
    val array = JSONArray(json)
    return List(array.length()) {
      val row = array.getJSONObject(it)
      Row(
        row.getString("chatId"),
        row.getString("title"),
        row.getString("subtitle"),
        State.valueOf(row.getString("state").uppercase()),
        row.getLong("at"),
      )
    }
  }

  /** Throws on a malformed list rather than storing it. */
  fun save(context: Context, json: String) {
    parse(json)
    prefs(context).edit().putString(KEY, json).apply()
  }

  fun rows(context: Context): List<Row> = parse(prefs(context).getString(KEY, null) ?: "[]")
}
