package dev.patchhq.app

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.RemoteViews

// Home-screen widget: one tap opens Patch and starts a voice call with the
// Manager. The tap is a `patch://call` VIEW intent, handled in JS by
// resolveDeepLink (src/lib/deepLink.ts) exactly like the launcher shortcuts.
class CallWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    for (id in ids) {
      val intent = Intent(Intent.ACTION_VIEW, Uri.parse("patch://call?chat=thread_manager"))
      intent.component = ComponentName(context.packageName, "dev.patchhq.app.MainActivity")
      val pending = PendingIntent.getActivity(
        context,
        0,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      val views = RemoteViews(context.packageName, R.layout.call_widget)
      views.setOnClickPendingIntent(R.id.call_widget_root, pending)
      manager.updateAppWidget(id, views)
    }
  }
}
