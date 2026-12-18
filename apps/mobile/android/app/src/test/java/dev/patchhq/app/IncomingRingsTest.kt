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
  fun aCallPushReadsAsARing() {
    val data =
      PushData.of(
        mapOf(
          "title" to "Patch is calling",
          "message" to "The build failed",
          "body" to """{"kind":"call","callId":"c1","chatId":"chat","callerName":"Deploy pipeline"}""",
        )
      )!!
    assertEquals("call", data.kind)
    assertFalse(data.autoAnswer)
    assertEquals(Ring("c1", "chat", "Deploy pipeline", "The build failed"), data.ring())
  }

  @Test
  fun aCallPushWithNoReasonOrNameStillRings() {
    val data =
      PushData.of(mapOf("title" to "Patch is calling", "message" to "", "body" to """{"kind":"call","callId":"c1","chatId":"chat"}"""))!!
    assertEquals(Ring("c1", "chat", "Patch is calling", null), data.ring())
  }

  @Test
  fun aCallPushMissingItsChatIsNotARing() {
    val data = PushData.of(mapOf("body" to """{"kind":"call","callId":"c1"}"""))!!
    assertNull(data.ring())
  }

  @Test
  fun anEndedPushNamesItsCall() {
    val data = PushData.of(mapOf("body" to """{"kind":"call_ended","callId":"c1"}"""))!!
    assertEquals("call_ended", data.kind)
    assertEquals("c1", data.callId)
  }

  @Test
  fun anAutoAnsweredCallSaysSo() {
    val data = PushData.of(mapOf("body" to """{"kind":"call","callId":"c1","chatId":"x","autoAnswer":"true"}"""))!!
    assertTrue(data.autoAnswer)
  }

  @Test
  fun aDataOnlyRingIsReadWrappedOrFlat() {
    val flat =
      PushData.of(mapOf("kind" to "call", "callId" to "c1", "chatId" to "chat", "callerName" to "Deploy", "reason" to "Done"))!!
    assertEquals(Ring("c1", "chat", "Deploy", "Done"), flat.ring())
    val wrapped =
      PushData.of(mapOf("body" to """{"kind":"call","callId":"c1","chatId":"chat","title":"Patch is calling","reason":"Done"}"""))!!
    assertEquals(Ring("c1", "chat", "Patch is calling", "Done"), wrapped.ring())
  }

  @Test
  fun aPushWithNoDataIsNotOurs() {
    assertNull(PushData.of(mapOf("title" to "hi")))
  }
}
