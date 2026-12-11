package dev.patchhq.app

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.view.View
import android.widget.RemoteViews

/** Home-screen list of unread chats; the header opens the unread view, a row opens its chat. */
class UnreadWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) =
    render(context, manager, ids)

  companion object {
    /** Redraw every placed widget from the stored list. */
    fun refresh(context: Context) {
      val manager = AppWidgetManager.getInstance(context)
      render(context, manager, manager.getAppWidgetIds(ComponentName(context, UnreadWidgetProvider::class.java)))
    }

    private fun render(context: Context, manager: AppWidgetManager, ids: IntArray) {
      val count = UnreadStore.rows(context).size
      val views = RemoteViews(context.packageName, R.layout.unread_widget)
      views.setTextViewText(R.id.unread_count, context.getString(R.string.unread_widget_count, count))
      views.setViewVisibility(R.id.unread_count, if (count > 0) View.VISIBLE else View.GONE)
      views.setOnClickPendingIntent(R.id.unread_header, HomeLinks.open(context, HomeLinks.UNREAD))
      views.setRemoteAdapter(R.id.unread_list, Intent(context, UnreadRowsService::class.java))
      views.setEmptyView(R.id.unread_list, R.id.unread_empty)
      views.setPendingIntentTemplate(R.id.unread_list, HomeLinks.rowTemplate(context))
      manager.updateAppWidget(ids, views)
      manager.notifyAppWidgetViewDataChanged(ids, R.id.unread_list)
    }
  }
}
