package dev.patchhq.app

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.RemoteViews
import android.widget.RemoteViewsService

/** Home-screen list of unread chats; the header opens the unread view, a row opens its chat. */
class UnreadWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    val feed = HomeStore.feed(context)
    val count = feed.unread.size
    ListWidget(
      R.layout.unread_widget,
      ChatRowsService.unread(context),
      if (feed.problem == null && count > 0) context.getString(R.string.unread_widget_count, count) else null,
      context.getString(feed.problem?.text ?: R.string.unread_widget_none),
      feed.problem != null,
      HomeLinks.open(context, HomeLinks.UNREAD),
      HomeLinks.rowTemplate(context),
    ).draw(context, manager, ids)
  }
}

/** Home-screen list of every chat, the ones needing the user first; a row opens its chat. */
class ChatsWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    val feed = HomeStore.feed(context)
    val waiting = feed.chats.count { it.state == ChatState.WAITING }
    ListWidget(
      R.layout.list_widget,
      ChatRowsService.all(context),
      if (feed.problem == null && waiting > 0) {
        context.resources.getQuantityString(R.plurals.home_need_you, waiting, waiting)
      } else {
        null
      },
      context.getString(feed.problem?.text ?: R.string.home_no_chats),
      feed.problem != null,
      HomeLinks.open(context, HomeLinks.CHATS),
      HomeLinks.rowTemplate(context),
    ).draw(context, manager, ids)
  }
}

class ChatRowsService : RemoteViewsService() {
  companion object {
    private const val UNREAD = "unread"

    fun unread(context: Context) = rows(context, UNREAD)

    fun all(context: Context) = rows(context, "all")

    // Android tells two lists apart by the intent's data, not its extras.
    private fun rows(context: Context, which: String) =
      Intent(context, ChatRowsService::class.java).setData(Uri.fromParts("rows", which, null))
  }

  override fun onGetViewFactory(intent: Intent): RemoteViewsFactory =
    Rows(applicationContext, intent.data?.schemeSpecificPart == UNREAD)

  private class Rows(private val context: Context, private val unreadOnly: Boolean) : ListRows<HomeChat>() {
    override fun load(): List<HomeChat> {
      val feed = HomeStore.feed(context)
      return when {
        feed.problem != null -> emptyList()
        unreadOnly -> feed.unread
        else -> feed.chats
      }
    }

    override fun idOf(row: HomeChat) = row.chatId

    override fun draw(row: HomeChat): RemoteViews {
      val views = RemoteViews(context.packageName, R.layout.chat_row)
      views.setTextViewText(R.id.chat_row_title, row.title)
      views.setTextViewText(R.id.chat_row_line, row.line)
      views.setTextViewText(R.id.chat_row_when, HomeWidgets.whenText(context, row.at))
      views.setImageViewResource(R.id.chat_row_mark, row.state.mark)
      views.setInt(R.id.chat_row_mark, "setColorFilter", context.getColor(row.state.color))
      views.setContentDescription(R.id.chat_row_mark, context.getString(row.state.label))
      views.setOnClickFillInIntent(R.id.chat_row, HomeLinks.rowFillIn(HomeLinks.chat(row.chatId)))
      return views
    }
  }
}
