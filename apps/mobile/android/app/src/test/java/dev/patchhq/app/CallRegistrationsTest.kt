package dev.patchhq.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CallRegistrationsTest {
  private val calls = CallRegistrations<String>()

  @Test
  fun aCallInUseIsGivenBackToHangUp() {
    val request = calls.ask()
    assertTrue(calls.arrived(request, "call"))
    assertEquals("call", calls.control)
    assertEquals("call", calls.letGo(2))
    assertNull(calls.control)
    assertFalse(calls.isCurrent(request))
  }

  @Test
  fun aCallLetGoOfBeforeAndroidTookItIsHungUpWhenItArrives() {
    val request = calls.ask()
    assertNull(calls.letGo(2))
    assertFalse(calls.arrived(request, "late"))
    assertEquals(2, request.cause)
    assertNull(calls.control)
  }

  @Test
  fun aCallPausedAndResumedBeforeItArrivedIsOnlyTheSecondOne() {
    val first = calls.ask()
    calls.letGo(2)
    val second = calls.ask()
    assertFalse(calls.arrived(first, "first"))
    assertTrue(calls.arrived(second, "second"))
    assertEquals("second", calls.control)
  }
}
