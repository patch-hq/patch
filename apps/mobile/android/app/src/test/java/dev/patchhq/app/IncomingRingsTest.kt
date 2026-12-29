package dev.patchhq.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class IncomingRingsTest {
  private fun ring(id: String = "c1") = Ring(callId = id, chatId = "chat", title = "Deploy", reason = "why")

  @Test
  fun aCallRingsOnceThoughItArrivesTwice() {
    val book = RingBook()
    assertTrue(book.shouldRing("c1"))
    book.start(ring())
    assertFalse(book.shouldRing("c1"))
  }

  @Test
  fun oneRingAtATime() {
    val book = RingBook()
    book.start(ring("c1"))
    assertFalse(book.shouldRing("c2"))
  }

  @Test
  fun aFinishedCallNeverRingsAgain() {
    val book = RingBook()
    book.start(ring())
    book.finish("c1")
    assertNull(book.current)
    assertFalse(book.shouldRing("c1"))
    assertTrue(book.shouldRing("c2"))
  }

  @Test
  fun aCallEndedBeforeItsPushArrivesNeverRings() {
    val book = RingBook()
    book.finish("late")
    assertFalse(book.shouldRing("late"))
  }

  @Test
  fun answeringMarksOnlyTheRingingCall() {
    val book = RingBook()
    book.start(ring())
    assertNull(book.answered("other"))
    assertTrue(book.answered("c1")!!.answered)
    assertTrue(book.current!!.answered)
  }

  @Test
  fun theFinishedListIsBounded() {
    val book = RingBook(keep = 2)
    book.finish("a")
    book.finish("b")
    book.finish("c")
    assertTrue(book.shouldRing("a"))
    assertFalse(book.shouldRing("c"))
  }

  @Test
  fun aTimerPushNamesItsTimer() {
    val data = PushData.of(mapOf("body" to """{"kind":"timer_ended","timerId":"t1"}"""))!!
    assertEquals("timer_ended", data.kind)
    assertEquals("t1", data.timerId)
    assertNull(PushData.of(mapOf("kind" to "timer"))!!.timerId)
  }

  @Test
  fun anAutoAnsweredCallSaysSo() {
    val data = PushData.of(mapOf("body" to """{"kind":"call","callId":"c1","chatId":"x","autoAnswer":"true"}"""))!!
    assertTrue(data.autoAnswer)
  }

  @Test
  fun aDataOnlyPushIsReadWrappedOrFlat() {
    assertEquals("call", PushData.of(mapOf("kind" to "call", "callId" to "c1"))!!.kind)
    assertEquals("call", PushData.of(mapOf("body" to """{"kind":"call","callId":"c1"}"""))!!.kind)
  }

  @Test
  fun aPushWithNoDataIsNotOurs() {
    assertNull(PushData.of(mapOf("title" to "hi")))
  }
}
