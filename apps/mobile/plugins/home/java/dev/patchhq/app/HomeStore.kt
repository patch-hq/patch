package dev.patchhq.app

import android.content.Context

/** What the widgets keep between draws, so they draw without the app running. */
object HomeStore {
  private const val PREFS = "patch_home_widgets"
  private const val FEED = "feed"
  private const val SHOWN = "shown."

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  /** Throws on a malformed feed rather than storing it. */
  fun save(context: Context, json: String) {
    HomeFeed.parse(json)
    prefs(context).edit().putString(FEED, json).apply()
  }

  fun feed(context: Context): HomeFeed =
    prefs(context).getString(FEED, null)?.let(HomeFeed::parse)
      ?: HomeFeed(HomeProblem.UNPAIRED, emptyList())

  /** The chat a One chat widget was stepped to; null when it never was. */
  fun shownChat(context: Context, widgetId: Int): String? = prefs(context).getString(SHOWN + widgetId, null)

  fun showChat(context: Context, widgetId: Int, chatId: String) =
    prefs(context).edit().putString(SHOWN + widgetId, chatId).apply()

  fun forgetWidgets(context: Context, widgetIds: IntArray) {
    val edit = prefs(context).edit()
    widgetIds.forEach { edit.remove(SHOWN + it) }
    edit.apply()
  }
}
