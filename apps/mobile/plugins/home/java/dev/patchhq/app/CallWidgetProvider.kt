package dev.patchhq.app

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.widget.RemoteViews

/** One tap starts a voice call with the Manager. */
class CallWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    val views = RemoteViews(context.packageName, R.layout.call_widget)
    views.setOnClickPendingIntent(R.id.call_widget_root, HomeLinks.open(context, HomeLinks.CALL_MANAGER))
    manager.updateAppWidget(ids, views)
  }
}
