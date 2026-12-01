package dev.patchhq.app

/**
 * What the call notification says, apart from the Android objects that draw it,
 * so it can be tested without a device. The chat is the caller and the system's
 * CallStyle draws the timer, so the body only carries what the call adds.
 */
object CallNotificationText {
  /** Mode (when not a plain call) and cost, joined; null when there is nothing to add. A paused call has no cost running. */
  fun body(mode: String, paused: Boolean, cost: String?): String? =
    listOfNotNull(
        if (paused) "Paused" else if (mode == "hands-free") "Hands-free" else null,
        cost?.takeIf { !paused && it.isNotBlank() },
      )
      .joinToString(" · ")
      .takeIf { it.isNotEmpty() }

  /** The link a tap on the notification opens: the call's chat (the app's `patch://chats/<id>` route). */
  fun chatLink(chat: String?): String {
    require(!chat.isNullOrBlank()) { "a call notification needs the chat it is for" }
    return "patch://chats/$chat"
  }

  /** CallStyle arrived with Android 12 (API 31); below it the call is an ordinary ongoing notification. */
  fun usesCallStyle(sdkInt: Int): Boolean = sdkInt >= 31

  enum class Action { HANG_UP, MUTE, MODE, RESUME }

  /**
   * The buttons, in order. CallStyle draws Hang up itself, so it is only an
   * action of its own where there is no CallStyle.
   */
  fun actions(callStyle: Boolean, paused: Boolean): List<Action> {
    val hangUp = if (callStyle) emptyList() else listOf(Action.HANG_UP)
    return if (paused) listOf(Action.RESUME) + hangUp else hangUp + listOf(Action.MUTE, Action.MODE)
  }
}
