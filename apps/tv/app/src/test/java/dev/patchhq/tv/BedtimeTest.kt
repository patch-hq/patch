package dev.patchhq.tv

import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class BedtimeTest {
    private fun at(iso: String) = Instant.parse(iso).toEpochMilli()

    @Test fun notBedtimeInTheAfternoon() {
        assertEquals(Bedtime.State(false, "2026-12-01"), Bedtime.state(at("2026-12-01T15:00:00Z"), "Europe/London", "22:00", "08:00"))
    }

    @Test fun startsAtTheStartTimeNamedForThatEvening() {
        assertEquals(Bedtime.State(true, "2026-12-01"), Bedtime.state(at("2026-12-01T22:00:00Z"), "Europe/London", "22:00", "08:00"))
    }

    @Test fun smallHoursBelongToTheNightThatBeganTheEveningBefore() {
        assertEquals(Bedtime.State(true, "2026-12-01"), Bedtime.state(at("2026-12-02T03:30:00Z"), "Europe/London", "22:00", "08:00"))
    }

    @Test fun endsAtTheEndTime() {
        assertFalse(Bedtime.state(at("2026-12-02T08:00:00Z"), "Europe/London", "22:00", "08:00").active)
    }

    @Test fun readsTheTimeInTheAccountZone() {
        assertTrue(Bedtime.state(at("2026-07-01T21:30:00Z"), "Europe/London", "22:00", "08:00").active)
        assertFalse(Bedtime.state(at("2026-07-01T21:30:00Z"), "UTC", "22:00", "08:00").active)
    }

    @Test fun refusesAWindowWithNoLength() {
        assertThrows(IllegalArgumentException::class.java) { Bedtime.state(0, "UTC", "22:00", "22:00") }
    }
}
