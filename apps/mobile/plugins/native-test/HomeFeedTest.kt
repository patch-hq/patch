package dev.patchhq.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class HomeFeedTest {
  private fun row(id: String, state: String, at: Int, answer: String = """{"by":"reply"}""") =
    """{"chatId":"$id","title":"T $id","line":"l","state":"$state","at":$at,"answer":$answer}"""

  private fun feed(vararg rows: String, problem: String = "null") =
    HomeFeed.parse("""{"problem":$problem,"chats":[${rows.joinToString()}]}""")

  @Test
  fun readsWhatJsHandsOver() {
    val feed =
      feed(
        row("a", "waiting", 3, """{"by":"approval","requestId":"r","notice":"n"}"""),
        row("b", "waiting", 2, """{"by":"question","requestId":"q","questionText":"Which?","notice":"n"}"""),
        row("c", "waiting", 1, """{"by":"opening"}"""),
      )
    assertNull(feed.problem)
    assertEquals(
      listOf(Answer.Approval("r", "n"), Answer.Question("q", "Which?", "n"), Answer.Opening),
      feed.chats.map { it.answer },
    )
    assertEquals(HomeProblem.UNREACHABLE, feed(problem = "\"unreachable\"").problem)
  }

  @Test
  fun refusesAFeedItCannotRead() {
    assertThrows(IllegalArgumentException::class.java) { feed(row("a", "asleep", 1)) }
    assertThrows(IllegalArgumentException::class.java) { feed(row("a", "read", 1, """{"by":"magic"}""")) }
  }

  @Test
  fun unreadIsTheReadySetTheLastTouchedFirst() {
    val feed = feed(row("w", "waiting", 1), row("f", "failed", 2), row("d", "ready", 3), row("r", "running", 9), row("x", "read", 8))
    assertEquals(listOf("d", "f", "w"), feed.unread.map { it.chatId })
  }

  @Test
  fun stepsRoundTheChatsAndStartsAtTheFirst() {
    val feed = feed(row("a", "read", 3), row("b", "read", 2), row("c", "read", 1))
    assertEquals("b", feed.step(null, 1)?.chatId)
    assertEquals("c", feed.step("a", -1)?.chatId)
    assertEquals("a", feed.step("c", 1)?.chatId)
    assertEquals(0, feed.indexOf("gone"))
    assertNull(feed().step("a", 1))
  }
}
