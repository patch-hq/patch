package dev.patchhq.app

import android.content.Context
import android.content.Intent
import android.text.format.DateUtils
import android.widget.RemoteViews
import android.widget.RemoteViewsService

/** Feeds the unread widget's list one row at a time, so its size does not matter. */
class UnreadRowsService : RemoteViewsService() {
  override fun onGetViewFactory(intent: Intent): RemoteViewsFactory = Rows(applicationContext)

  private class Rows(private val context: Context) : RemoteViewsFactory {
    private var rows = emptyList<UnreadStore.Row>()

    override fun onDataSetChanged() {
      rows = UnreadStore.rows(context)
    }

    override fun getCount() = rows.size

    override fun getViewAt(position: Int): RemoteViews {
      val row = rows[position]
      val views = RemoteViews(context.packageName, R.layout.unread_row)
      views.setTextViewText(R.id.unread_row_title, row.title)
      views.setTextViewText(R.id.unread_row_preview, row.subtitle)
      views.setTextViewText(R.id.unread_row_when, whenText(row.at))
      views.setInt(R.id.unread_row_status, "setColorFilter", context.getColor(row.state.color))
      views.setOnClickFillInIntent(R.id.unread_row, HomeLinks.rowFillIn(HomeLinks.chat(row.chatId)))
      return views
    }

    private fun whenText(at: Long): String =
      if (DateUtils.isToday(at)) DateUtils.formatDateTime(context, at, DateUtils.FORMAT_SHOW_TIME)
      else DateUtils.formatDateTime(context, at, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_ABBREV_MONTH)

    override fun getItemId(position: Int) = rows[position].chatId.hashCode().toLong()

    override fun hasStableIds() = true

    override fun getViewTypeCount() = 1

    override fun getLoadingView(): RemoteViews? = null

    override fun onCreate() {}

    override fun onDestroy() {}
  }
}
