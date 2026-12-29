package dev.patchhq.app

import androidx.annotation.ColorRes
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import org.json.JSONObject

/** Why the widgets cannot show the chats as they are now. */
enum class HomeProblem(@StringRes val text: Int) {
  UNPAIRED(R.string.home_unpaired),
  UNREACHABLE(R.string.home_unreachable),
}

enum class ChatState(
  val unread: Boolean,
  @DrawableRes val mark: Int,
  @ColorRes val color: Int,
  @StringRes val label: Int,
  @DrawableRes val chip: Int,
  @ColorRes val chipText: Int,
) {
  WAITING(
    true, R.drawable.status_ring, R.color.status_waiting,
    R.string.home_waiting, R.drawable.widget_chip_waiting, R.color.home_waiting_ink,
  ),
  FAILED(
    true, R.drawable.status_ring, R.color.status_failed,
    R.string.home_failed, R.drawable.widget_chip_waiting, R.color.status_failed,
  ),
  READY(
    true, R.drawable.status_ring, R.color.status_ready,
    R.string.home_ready, R.drawable.widget_chip_accent, R.color.home_green,
  ),
  RUNNING(
    false, R.drawable.status_dot, R.color.status_ready,
    R.string.home_running, R.drawable.widget_chip_accent, R.color.home_green,
  ),
  READ(
    false, R.drawable.status_read, R.color.home_faint,
    R.string.home_read, R.drawable.widget_field, R.color.home_muted,
  ),
}

/** What the user can do about a chat from the home screen. */
sealed interface Answer {
  data object Reply : Answer
  data class Question(val requestId: String, val questionText: String, val notice: String) : Answer
  data class Approval(val requestId: String, val notice: String) : Answer
  /** Its request has to be read whole, in the chat. */
  data object Opening : Answer
}

data class HomeChat(
  val chatId: String,
  val title: String,
  val line: String,
  val state: ChatState,
  val at: Long,
  val answer: Answer,
)

/** The chats JS last handed over (PatchHomeWidgets.setChats), the ones needing the user first. */
data class HomeFeed(val problem: HomeProblem?, val chats: List<HomeChat>) {
  val unread: List<HomeChat>
    get() = chats.filter { it.state.unread }.sortedByDescending { it.at }

  /** Where the One chat widget is: on the chat it was stepped to, or the first once that has gone. */
  fun indexOf(chatId: String?): Int = chats.indexOfFirst { it.chatId == chatId }.coerceAtLeast(0)

  /** The chat [by] places on from [chatId], going round at the ends. */
  fun step(chatId: String?, by: Int): HomeChat? =
    if (chats.isEmpty()) null else chats[(indexOf(chatId) + by).mod(chats.size)]

  companion object {
    /** Throws on a malformed list. */
    fun parse(json: String): HomeFeed {
      val feed = JSONObject(json)
      val chats = feed.getJSONArray("chats")
      return HomeFeed(
        if (feed.isNull("problem")) null else HomeProblem.valueOf(feed.getString("problem").uppercase()),
        List(chats.length()) { chatOf(chats.getJSONObject(it)) },
      )
    }

    private fun chatOf(row: JSONObject) =
      HomeChat(
        row.getString("chatId"),
        row.getString("title"),
        row.getString("line"),
        ChatState.valueOf(row.getString("state").uppercase()),
        row.getLong("at"),
        answerOf(row.getJSONObject("answer")),
      )

    private fun answerOf(answer: JSONObject): Answer =
      when (val by = answer.getString("by")) {
        "reply" -> Answer.Reply
        "opening" -> Answer.Opening
        "approval" -> Answer.Approval(answer.getString("requestId"), answer.getString("notice"))
        "question" ->
          Answer.Question(
            answer.getString("requestId"),
            answer.getString("questionText"),
            answer.getString("notice"),
          )
        else -> throw IllegalArgumentException("unknown answer $by")
      }
  }
}
