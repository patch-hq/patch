package dev.patchhq.app

import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri

/** The `patch://` links the home-screen widgets open; JS resolves them in src/lib/deepLink.ts. */
object HomeLinks {
  const val CALL_MANAGER = "patch://call?chat=thread_manager"
  const val CHATS = "patch://home"
  const val NEW_CHAT = "patch://new-chat"
  const val UNREAD = "patch://chats?view=unread"

  fun chat(id: String) = "patch://chats/$id"

  private fun view(context: Context, uri: String?) =
    Intent(Intent.ACTION_VIEW, uri?.let(Uri::parse))
      .setComponent(ComponentName(context, MainActivity::class.java))

  fun open(context: Context, uri: String): PendingIntent =
    PendingIntent.getActivity(
      context, 0, view(context, uri), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

  /** Template for list rows: each row's fill-in intent supplies the link. */
  fun rowTemplate(context: Context): PendingIntent =
    PendingIntent.getActivity(
      context, 0, view(context, null), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE,
    )

  fun rowFillIn(uri: String): Intent = Intent().setData(Uri.parse(uri))
}
