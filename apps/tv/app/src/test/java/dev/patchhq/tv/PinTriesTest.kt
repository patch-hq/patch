package dev.patchhq.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PinTriesTest {
    private fun after(wrong: Int) = PinTries(wrong - 1).wrongAt(1_000)

    @Test fun everyFifthWrongPinShutsTheKeypadForLonger() {
        assertEquals(listOf(0L, 30_000L, 0L, 60_000L, 120_000L), listOf(4, 5, 6, 10, 15).map { after(it).waitMs(1_000) })
        assertEquals(15 * 60_000L, after(30).waitMs(1_000))
        assertEquals(15 * 60_000L, after(5_000).waitMs(1_000))
    }

    @Test fun theKeypadOpensWhenTheWaitIsOver() {
        assertEquals(10_000L, after(5).waitMs(21_000))
        assertEquals(0L, after(5).waitMs(31_000))
    }

    @Test fun saysHowLongIsLeft() {
        assertEquals("Too many tries. Wait 30 seconds.", after(5).waitWords(1_000))
        assertEquals("Too many tries. Wait 2 minutes.", after(15).waitWords(1_000))
        assertNull(after(5).waitWords(31_000))
    }
}
