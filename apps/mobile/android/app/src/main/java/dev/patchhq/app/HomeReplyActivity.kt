package dev.patchhq.app

import android.app.Activity
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.widget.EditText
import android.widget.ImageView
import android.widget.TextView
import androidx.core.os.bundleOf
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.updatePadding
import java.util.UUID

/** The reply sheet, over the home screen: Patch itself does not open. */
class HomeReplyActivity : Activity() {
  private lateinit var chat: HomeChat
  private lateinit var field: EditText
  private lateinit var send: TextView
  private lateinit var status: TextView
  /** The text last sent and its message id: the host takes one id once, so sending the same text again is a retry. */
  private var attempt: Pair<String, String>? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val chatId = intent.data!!.schemeSpecificPart
    val held = HomeStore.feed(this).chats.find { it.chatId == chatId } ?: return finish()
    chat = held
    WindowCompat.setDecorFitsSystemWindows(window, false)
    setContentView(R.layout.home_reply)
    keepAboveKeyboard()
    findViewById<View>(R.id.reply_outside).setOnClickListener { finish() }
    findViewById<ImageView>(R.id.reply_mark).apply {
      setImageResource(chat.state.mark)
      setColorFilter(getColor(chat.state.color))
    }
    findViewById<TextView>(R.id.reply_title).text = chat.title
    findViewById<TextView>(R.id.reply_line).text = chat.line
    status = findViewById(R.id.reply_status)
    field = findViewById(R.id.reply_field)
    field.hint = getString(R.string.home_reply_to, chat.title)
    send = findViewById(R.id.reply_send)
    send.setOnClickListener { send() }
    attempt = savedInstanceState?.getStringArray(ATTEMPT)?.let { (text, id) -> text to id }
    field.requestFocus()
  }

  override fun onSaveInstanceState(outState: Bundle) {
    super.onSaveInstanceState(outState)
    attempt?.let { (text, id) -> outState.putStringArray(ATTEMPT, arrayOf(text, id)) }
  }

  private fun keepAboveKeyboard() =
    ViewCompat.setOnApplyWindowInsetsListener(findViewById(R.id.reply_root)) { root, insets ->
      val bars = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime()
      root.updatePadding(bottom = insets.getInsets(bars).bottom)
      insets
    }

  private fun send() {
    val text = field.text.toString().trim()
    if (text.isEmpty()) return
    val id = attempt?.takeIf { it.first == text }?.second ?: "home-${UUID.randomUUID()}"
    attempt = text to id
    show(Delivery.SENDING)
    HomeActions.send(applicationContext, id, action(text)) { runOnUiThread { show(it) } }
  }

  private fun action(text: String): Bundle {
    val action = bundleOf("by" to "reply", "chatId" to chat.chatId, "text" to text)
    (chat.answer as? Answer.Question)?.let {
      action.putString("by", "question")
      action.putString("requestId", it.requestId)
      action.putString("questionText", it.questionText)
      action.putString("notice", it.notice)
    }
    return action
  }

  private fun show(delivery: Delivery) {
    status.visibility = View.VISIBLE
    status.setText(delivery.text)
    status.setTextColor(getColor(if (delivery.canAnswer || delivery == Delivery.REFUSED) R.color.status_waiting else R.color.home_green))
    send.isEnabled = delivery.canAnswer
    field.isEnabled = delivery.canAnswer
    if (delivery == Delivery.SENT) status.animate().setDuration(SENT_SHOWN_MS).alpha(0.99f).withEndAction(::finish)
  }

  companion object {
    private const val ATTEMPT = "attempt"
    private const val SENT_SHOWN_MS = 900L

    fun open(context: Context, chatId: String): PendingIntent =
      PendingIntent.getActivity(
        context,
        0,
        Intent(context, HomeReplyActivity::class.java).setData(Uri.fromParts("reply", chatId, null)),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
  }
}
