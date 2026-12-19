package dev.patchhq.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class CallNotificationTextTest {
  @Test
  fun aPlainCallWithNoCostSaysNothingBeyondTheCaller() {
    assertNull(CallNotificationText.body("call", paused = false, line = null, cost = null))
  }

  @Test
  fun theCostIsTheBodyOfAPlainCall() {
    assertEquals("$0.02", CallNotificationText.body("call", paused = false, line = null, cost = "$0.02"))
  }

  @Test
  fun handsFreeIsNamedBesideTheCost() {
    assertEquals(
      "Hands-free · ≈ $0.02",
      CallNotificationText.body("hands-free", paused = false, line = null, cost = "≈ $0.02"),
    )
  }

  @Test
  fun aPausedCallSaysPausedAndShowsNoCost() {
    assertEquals("Paused", CallNotificationText.body("call", paused = true, line = null, cost = "$0.02"))
  }

  @Test
  fun aCallHeldForAnotherSaysOnHold() {
    assertEquals("On hold", CallNotificationText.body("call", paused = true, line = "On hold", cost = "$0.02"))
  }

  @Test
  fun aLineThatIsNotLiveSaysSoFirst() {
    assertEquals(
      "Lost contact · $0.02",
      CallNotificationText.body("call", paused = false, line = "Lost contact", cost = "$0.02"),
    )
    assertEquals(
      "Connecting… · Hands-free",
      CallNotificationText.body("hands-free", paused = false, line = "Connecting…", cost = null),
    )
  }

  @Test
  fun aTapOpensTheCallsChat() {
    assertEquals("patch://chats/thread_manager", CallNotificationText.chatLink("thread_manager"))
  }

  @Test
  fun aNotificationWithNoChatIsRefused() {
    assertThrows(IllegalArgumentException::class.java) { CallNotificationText.chatLink(null) }
  }

  @Test
  fun callStyleStartsAtAndroid12() {
    assertEquals(false, CallNotificationText.usesCallStyle(29))
    assertEquals(false, CallNotificationText.usesCallStyle(30))
    assertEquals(true, CallNotificationText.usesCallStyle(31))
    assertEquals(true, CallNotificationText.usesCallStyle(34))
  }

  @Test
  fun withCallStyleTheSystemDrawsHangUp() {
    assertEquals(
      listOf(CallNotificationText.Action.MUTE, CallNotificationText.Action.PAUSE),
      CallNotificationText.actions(callStyle = true, paused = false),
    )
    assertEquals(
      listOf(CallNotificationText.Action.RESUME),
      CallNotificationText.actions(callStyle = true, paused = true),
    )
  }

  @Test
  fun withoutCallStyleHangUpIsAnActionBesideMute() {
    assertEquals(
      listOf(
        CallNotificationText.Action.HANG_UP,
        CallNotificationText.Action.MUTE,
        CallNotificationText.Action.PAUSE,
      ),
      CallNotificationText.actions(callStyle = false, paused = false),
    )
    assertEquals(
      listOf(CallNotificationText.Action.RESUME, CallNotificationText.Action.HANG_UP),
      CallNotificationText.actions(callStyle = false, paused = true),
    )
  }

  @Test
  fun thePromotionRequestIsAndroidsOwnExtra() {
    // Notification.EXTRA_REQUEST_PROMOTED_ONGOING on API 36; a typo here would
    // silently leave the call unpromoted.
    assertEquals("android.requestPromotedOngoing", CallNotificationText.EXTRA_REQUEST_PROMOTED_ONGOING)
  }
}
