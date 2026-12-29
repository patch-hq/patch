package dev.patchhq.tv

/**
 * What the server's clock read when this TV started, as of the last bedtime it was sent. The time is that plus how
 * long the TV has been on, so setting the TV's own clock moves nothing. It holds for the one start, [boot].
 */
data class ServerTime(val boot: Int, val atBootMs: Long) {
    companion object {
        /** The time now: the server's, or the TV's own [wallMs] until the server has been heard from since it started. */
        fun now(known: ServerTime?, boot: Int, sinceBootMs: Long, wallMs: Long): Long =
            if (known != null && known.boot == boot) known.atBootMs + sinceBootMs else wallMs
    }
}
