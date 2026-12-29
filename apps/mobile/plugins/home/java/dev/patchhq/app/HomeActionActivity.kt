package dev.patchhq.app

import android.app.Activity
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.core.os.bundleOf

/**
 * Where a tap on a widget that does something arrives. A `patch://` link only ever opens a screen, as any app can
 * send one; this is not exported, so what reaches it is Patch's own widget. It shows nothing.
 */
class HomeActionActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    when (intent.action) {
      VOICE_CHAT -> {
        PatchHomeWidgetsModule.voiceChatTapped(application)
        startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      }
      DECIDE -> {
        val action = intent.getBundleExtra(ACTION)!!
        HomeActions.decide(applicationContext, action.getString("requestId")!!, action)
      }
      NOTICE -> Notices.open(this, intent.data!!.schemeSpecificPart)
    }
    finish()
  }

  companion object {
    private const val VOICE_CHAT = "dev.patchhq.app.home.VOICE_CHAT"
    private const val DECIDE = "dev.patchhq.app.home.DECIDE"
    private const val NOTICE = "dev.patchhq.app.home.NOTICE"
    private const val ACTION = "action"

    private fun intent(context: Context, action: String) =
      Intent(context, HomeActionActivity::class.java).setAction(action)

    private fun pending(context: Context, intent: Intent, mutability: Int) =
      PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or mutability)

    fun voiceChat(context: Context): PendingIntent =
      pending(context, intent(context, VOICE_CHAT), PendingIntent.FLAG_IMMUTABLE)

    fun decide(context: Context, chatId: String, approval: Answer.Approval, decision: String): PendingIntent =
      pending(
        context,
        intent(context, DECIDE)
          .setData(Uri.fromParts("decide", "$chatId/${approval.requestId}/$decision", null))
          .putExtra(
            ACTION,
            bundleOf(
              "by" to "approval",
              "chatId" to chatId,
              "requestId" to approval.requestId,
              "notice" to approval.notice,
              "decision" to decision,
            ),
          ),
        PendingIntent.FLAG_IMMUTABLE,
      )

    /** Template for the notification rows: each row's fill-in intent names its notification. */
    fun noticeTemplate(context: Context): PendingIntent =
      pending(context, intent(context, NOTICE), PendingIntent.FLAG_MUTABLE)

    fun noticeFillIn(id: String): Intent = Intent().setData(Uri.fromParts("notice", id, null))
  }
}
