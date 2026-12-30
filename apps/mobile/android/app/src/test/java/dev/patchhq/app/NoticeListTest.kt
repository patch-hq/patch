package dev.patchhq.app

import org.junit.Assert.assertEquals
import org.junit.Test

class NoticeListTest {
  private fun notice(id: String, at: Long, text: String = "t") = Notice(id, "Chat", text, at)

  @Test
  fun showsOneJustPostedBeforeAndroidListsIt() {
    val list = NoticeList()
    list.posted(notice("b", 2))
    assertEquals(listOf("b", "a"), list.showing(listOf(notice("a", 1))).map { it.id })
    assertEquals(listOf("b", "a"), list.showing(listOf(notice("a", 1), notice("b", 2))).map { it.id })
    // Android listed it, so from here Android says when it goes.
    assertEquals(listOf("a"), list.showing(listOf(notice("a", 1))).map { it.id })
  }

  @Test
  fun hidesOneJustDismissedWhileAndroidStillListsIt() {
    val list = NoticeList()
    list.gone("a")
    assertEquals(emptyList<Notice>(), list.showing(listOf(notice("a", 1))))
    assertEquals(emptyList<Notice>(), list.showing(emptyList()))
    assertEquals(listOf("a"), list.showing(listOf(notice("a", 3))).map { it.id })
  }

  @Test
  fun aReplacedNoticeShowsItsNewWords() {
    val list = NoticeList()
    list.posted(notice("a", 2, "Sent"))
    assertEquals(listOf("Sent"), list.showing(listOf(notice("a", 1, "Which night?"))).map { it.text })
  }

  @Test
  fun oneDismissedBeforeItWasListedNeverShows() {
    val list = NoticeList()
    list.posted(notice("a", 1))
    list.gone("a")
    assertEquals(emptyList<Notice>(), list.showing(emptyList()))
  }
}
