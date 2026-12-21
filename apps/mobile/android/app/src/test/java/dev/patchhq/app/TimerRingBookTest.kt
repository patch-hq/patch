package dev.patchhq.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TimerRingBookTest {
  @Test
  fun aTimerRingsUntilItEnds() {
    val book = TimerRingBook()
    assertTrue(book.shouldRing("t1"))
    book.end("t1")
    assertFalse(book.shouldRing("t1"))
    assertTrue(book.shouldRing("t2"))
  }

  @Test
  fun itRemembersOnlyTheLatestEnds() {
    val book = TimerRingBook(keep = 2)
    book.end("a")
    book.end("b")
    book.end("c")
    assertTrue(book.shouldRing("a"))
    assertFalse(book.shouldRing("c"))
  }

  @Test
  fun aDataOnlyTimerPushReadsItsWords() {
    val data = PushData.of(mapOf("kind" to "timer", "timerId" to "t1", "title" to "Alarm", "body" to "Eggs is done"))
    assertEquals(TimerRing("t1", "Alarm", "Eggs is done"), data?.timerRing())
    assertEquals("timer", data?.kind)
  }

  @Test
  fun aTimerPushWithoutItsTimerDoesNotRing() {
    assertEquals(null, PushData.of(mapOf("kind" to "timer"))?.timerRing())
  }

  @Test
  fun anEndedPushNamesItsTimer() {
    assertEquals("t1", PushData.of(mapOf("kind" to "timer_ended", "timerId" to "t1"))?.timerId)
  }
}
