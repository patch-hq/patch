package dev.patchhq.app

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews
import android.widget.RemoteViewsService

/** Home-screen list of the notifications Patch is showing; a row does what tapping the notification does. */
class NotificationsWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    val count = Notices.showing(context).size
    ListWidget(
      R.layout.list_widget,
      Intent(context, NoticeRowsService::class.java),
      if (count > 0) context.getString(R.string.home_new, count) else null,
      context.getString(R.string.home_nothing_new),
      false,
      HomeLinks.open(context, HomeLinks.CHATS),
      HomeActionActivity.noticeTemplate(context),
    ).draw(context, manager, ids)
  }
}

class NoticeRowsService : RemoteViewsService() {
  override fun onGetViewFactory(intent: Intent): RemoteViewsFactory = Rows(applicationContext)

  private class Rows(private val context: Context) : ListRows<Notice>() {
    override fun load() = Notices.showing(context)

    override fun idOf(row: Notice) = row.id

    override fun draw(row: Notice): RemoteViews {
      val views = RemoteViews(context.packageName, R.layout.notice_row)
      views.setTextViewText(R.id.notice_row_title, row.title)
      views.setTextViewText(R.id.notice_row_text, row.text)
      views.setTextViewText(R.id.notice_row_when, HomeWidgets.whenText(context, row.at))
      views.setOnClickFillInIntent(R.id.notice_row, HomeActionActivity.noticeFillIn(row.id))
      return views
    }
  }
}
