package dev.patchhq.tv

import org.junit.Assert.assertEquals
import org.junit.Test

class ServerTimeTest {
    private val known = ServerTime(boot = 7, atBootMs = 1_000_000)

    @Test fun theTvsOwnClockChangesNothingOnceTheServerIsHeardFrom() {
        assertEquals(1_005_000L, ServerTime.now(known, boot = 7, sinceBootMs = 5_000, wallMs = 99))
    }

    @Test fun afterAStartTheTvsClockServesUntilTheServerIsHeardFrom() {
        assertEquals(99L, ServerTime.now(known, boot = 8, sinceBootMs = 5_000, wallMs = 99))
        assertEquals(99L, ServerTime.now(null, boot = 8, sinceBootMs = 5_000, wallMs = 99))
    }
}
