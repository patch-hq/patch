package dev.patchhq.tv

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/**
 * The TV's bedtime (spec/16 § TV): one window each night in the account's zone,
 * from [start] to [end] the next morning (or the same day when end is later).
 * Mirrors packages/wire/src/tv-bedtime.ts.
 */
object Bedtime {
    data class State(val active: Boolean, val night: String)

    fun state(nowMs: Long, zone: String, start: String, end: String): State {
        require(start != end) { "Bedtime start and end are the same time." }
        val at = Instant.ofEpochMilli(nowMs).atZone(ZoneId.of(zone))
        val time = "%02d:%02d".format(at.hour, at.minute)
        val day: LocalDate = at.toLocalDate()
        if (start < end) return State(time >= start && time < end, day.toString())
        if (time >= start) return State(true, day.toString())
        if (time < end) return State(true, day.minusDays(1).toString())
        return State(false, day.toString())
    }
}
