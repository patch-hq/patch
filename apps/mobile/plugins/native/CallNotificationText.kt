package dev.patchhq.app

/**
 * What the call notification says, apart from the Android objects that draw it,
 * so it can be tested without a device. The chat is the caller and the system's
 * CallStyle draws the timer, so the body only carries what the call adds.
 */
object CallNotificationText {
  /**
   * What the line is doing when it is not simply live (`line`: "Connecting…",
   * "Lost contact"), the mode (when not a plain call) and the cost, joined;
   * null when there is nothing to add. A paused call says only that: it has no
   * line and no cost running.
   */
  fun body(mode: String, paused: Boolean, line: String?, cost: String?): String? =
    (if (paused) listOf(line?.takeIf { it.isNotBlank() } ?: "Paused")
      else
        listOfNotNull(
          line?.takeIf { it.isNotBlank() },
          if (mode == "hands-free") "Hands-free" else null,
          cost?.takeIf { it.isNotBlank() },
        ))
      .joinToString(" · ")
      .takeIf { it.isNotEmpty() }

  /** The link a tap on the notification opens: the call's chat (the app's `patch://chats/<id>` route). */
  fun chatLink(chat: String?): String {
    require(!chat.isNullOrBlank()) { "a call notification needs the chat it is for" }
    return "patch://chats/$chat"
  }

  /**
   * The extra that asks Android to promote the notification to a Live Update
   * (Notification.EXTRA_REQUEST_PROMOTED_ONGOING, API 36). Spelled out because
   * the app compiles against API 35; older Android ignores it. Promotion also
   * needs the POST_PROMOTED_NOTIFICATIONS permission in the manifest.
   */
  const val EXTRA_REQUEST_PROMOTED_ONGOING = "android.requestPromotedOngoing"

  /** CallStyle arrived with Android 12 (API 31); below it the call is an ordinary ongoing notification. */
  fun usesCallStyle(sdkInt: Int): Boolean = sdkInt >= 31

  enum class Action { HANG_UP, MUTE, PAUSE, RESUME }

  /**
   * The buttons, in order. CallStyle draws the hang-up button itself, with
   * Android's own label, so End is only an action of its own where there is no
   * CallStyle. CallStyle takes at most two of ours beside it, so hands-free is
   * left to the app.
   */
  fun actions(callStyle: Boolean, paused: Boolean): List<Action> {
    val hangUp = if (callStyle) emptyList() else listOf(Action.HANG_UP)
    return if (paused) listOf(Action.RESUME) + hangUp else hangUp + listOf(Action.MUTE, Action.PAUSE)
  }
}
