package dev.patchhq.app

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.view.View
import android.widget.RemoteViews

/** One chat at a time: arrows step through them, and it is answered in place. */
class OneChatWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    val feed = HomeStore.feed(context)
    for (id in ids) manager.updateAppWidget(id, draw(context, feed, id))
  }

  override fun onDeleted(context: Context, ids: IntArray) = HomeStore.forgetWidgets(context, ids)

  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != STEP) return super.onReceive(context, intent)
    val widgetId = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
    val feed = HomeStore.feed(context)
    feed.step(HomeStore.shownChat(context, widgetId), intent.getIntExtra(BY, 0))?.let {
      HomeStore.showChat(context, widgetId, it.chatId)
    }
    onUpdate(context, AppWidgetManager.getInstance(context), intArrayOf(widgetId))
  }

  private fun draw(context: Context, feed: HomeFeed, widgetId: Int): RemoteViews {
    val views = RemoteViews(context.packageName, R.layout.one_chat_widget)
    val index = feed.indexOf(HomeStore.shownChat(context, widgetId))
    val chat = if (feed.problem == null) feed.chats.getOrNull(index) else null
    views.show(R.id.one_chat, chat != null)
    views.show(R.id.one_message, chat == null)
    if (chat == null) {
      views.setTextViewText(R.id.one_message, context.getString(feed.problem?.text ?: R.string.home_no_chats))
      views.setOnClickPendingIntent(R.id.one_root, HomeLinks.open(context, HomeLinks.CHATS))
      return views
    }
    views.setOnClickPendingIntent(R.id.one_root, HomeLinks.open(context, HomeLinks.chat(chat.chatId)))
    views.setImageViewResource(R.id.one_mark, chat.state.mark)
    views.setInt(R.id.one_mark, "setColorFilter", context.getColor(chat.state.color))
    views.setTextViewText(R.id.one_title, chat.title)
    views.setTextViewText(R.id.one_line, chat.line)
    views.setTextViewText(R.id.one_state, context.getString(chat.state.label))
    views.setTextColor(R.id.one_state, context.getColor(chat.state.chipText))
    views.setInt(R.id.one_state, "setBackgroundResource", chat.state.chip)
    views.setTextViewText(R.id.one_position, context.getString(R.string.home_position, index + 1, feed.chats.size))
    views.setOnClickPendingIntent(R.id.one_previous, step(context, widgetId, -1))
    views.setOnClickPendingIntent(R.id.one_next, step(context, widgetId, 1))
    drawAnswer(context, views, chat)
    return views
  }

  private fun drawAnswer(context: Context, views: RemoteViews, chat: HomeChat) {
    val delivery = (chat.answer as? Answer.Approval)?.let { HomeActions.deliveryOf(it.requestId) }
    val approval = (chat.answer as? Answer.Approval)?.takeIf { delivery?.canAnswer != false }
    views.show(R.id.one_deny, approval != null)
    views.show(R.id.one_approve, approval != null)
    views.show(R.id.one_reply, chat.answer is Answer.Reply || chat.answer is Answer.Question)
    views.show(R.id.one_open, chat.answer is Answer.Opening || delivery == Delivery.REFUSED)
    views.show(R.id.one_delivery, delivery != null)
    delivery?.let { views.setTextViewText(R.id.one_delivery, context.getString(it.text)) }
    approval?.let {
      views.setOnClickPendingIntent(R.id.one_deny, HomeActionActivity.decide(context, chat.chatId, it, "deny"))
      views.setOnClickPendingIntent(R.id.one_approve, HomeActionActivity.decide(context, chat.chatId, it, "approve"))
    }
    views.setOnClickPendingIntent(R.id.one_reply, HomeReplyActivity.open(context, chat.chatId))
    views.setOnClickPendingIntent(R.id.one_open, HomeLinks.open(context, HomeLinks.chat(chat.chatId)))
  }

  private fun RemoteViews.show(id: Int, shown: Boolean) =
    setViewVisibility(id, if (shown) View.VISIBLE else View.GONE)

  private fun step(context: Context, widgetId: Int, by: Int): PendingIntent =
    PendingIntent.getBroadcast(
      context,
      0,
      Intent(context, OneChatWidgetProvider::class.java)
        .setAction(STEP)
        .setData(Uri.fromParts("step", "$widgetId/$by", null))
        .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId)
        .putExtra(BY, by),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

  private companion object {
    const val STEP = "dev.patchhq.app.home.STEP"
    const val BY = "by"
  }
}
