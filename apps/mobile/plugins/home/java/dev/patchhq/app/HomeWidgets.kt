package dev.patchhq.app

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.text.format.DateUtils
import android.view.View
import android.widget.RemoteViews
import androidx.annotation.LayoutRes

object HomeWidgets {
  /** Redraw every placed widget that shows chats. */
  fun redrawChats(context: Context) =
    redraw(context, UnreadWidgetProvider(), ChatsWidgetProvider(), OneChatWidgetProvider())

  fun redraw(context: Context, vararg providers: AppWidgetProvider) {
    val manager = AppWidgetManager.getInstance(context)
    for (provider in providers) {
      val ids = manager.getAppWidgetIds(ComponentName(context, provider.javaClass))
      if (ids.isNotEmpty()) provider.onUpdate(context, manager, ids)
    }
  }

  /** The time the Chats tab shows for a chat. */
  fun whenText(context: Context, at: Long): String =
    if (DateUtils.isToday(at)) DateUtils.formatDateTime(context, at, DateUtils.FORMAT_SHOW_TIME)
    else DateUtils.formatDateTime(context, at, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_ABBREV_MONTH)
}

/** A heading over a scrolling list, or over [message] when there is nothing to list. */
class ListWidget(
  @LayoutRes private val layout: Int,
  private val rows: Intent,
  private val count: String?,
  private val message: String,
  private val isProblem: Boolean,
  private val openHeader: PendingIntent,
  private val openRow: PendingIntent,
) {
  fun draw(context: Context, manager: AppWidgetManager, ids: IntArray) {
    val views = RemoteViews(context.packageName, layout)
    views.setTextViewText(R.id.list_count, count)
    views.setViewVisibility(R.id.list_count, if (count == null) View.GONE else View.VISIBLE)
    views.setTextViewText(R.id.list_message, message)
    views.setTextColor(
      R.id.list_message,
      context.getColor(if (isProblem) R.color.status_waiting else R.color.home_muted),
    )
    views.setOnClickPendingIntent(R.id.list_header, openHeader)
    views.setRemoteAdapter(R.id.list_rows, rows)
    views.setEmptyView(R.id.list_rows, R.id.list_message)
    views.setPendingIntentTemplate(R.id.list_rows, openRow)
    manager.updateAppWidget(ids, views)
    manager.notifyAppWidgetViewDataChanged(ids, R.id.list_rows)
  }
}

/** The rows of a list widget, asked for one at a time, so its size does not matter. */
abstract class ListRows<T> : android.widget.RemoteViewsService.RemoteViewsFactory {
  private var rows = emptyList<T>()

  abstract fun load(): List<T>
  abstract fun idOf(row: T): String
  abstract fun draw(row: T): RemoteViews

  override fun onDataSetChanged() {
    rows = load()
  }

  override fun getCount() = rows.size

  override fun getViewAt(position: Int): RemoteViews = draw(rows[position])

  override fun getItemId(position: Int) = idOf(rows[position]).hashCode().toLong()

  override fun hasStableIds() = true

  override fun getViewTypeCount() = 1

  override fun getLoadingView(): RemoteViews? = null

  override fun onCreate() {}

  override fun onDestroy() {}
}
