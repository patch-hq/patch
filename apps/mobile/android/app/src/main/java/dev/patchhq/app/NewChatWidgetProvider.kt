package dev.patchhq.app

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.widget.RemoteViews

/** The field opens the new-chat screen to type in; the mic starts a voice chat there. */
class NewChatWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    val views = RemoteViews(context.packageName, R.layout.new_chat_widget)
    views.setOnClickPendingIntent(R.id.new_chat_root, HomeLinks.open(context, HomeLinks.NEW_CHAT))
    views.setOnClickPendingIntent(R.id.new_chat_mic, HomeActionActivity.voiceChat(context))
    manager.updateAppWidget(ids, views)
  }
}
