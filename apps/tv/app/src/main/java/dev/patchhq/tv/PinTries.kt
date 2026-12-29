package dev.patchhq.tv

/**
 * The wrong PINs entered since the last right one, the latest once the TV had been on for [lastMs] in its start
 * [boot]. Every fifth shuts the keypad, for longer each time. No clock ends the wait, and a restart begins it again.
 */
data class PinTries(val wrong: Int = 0, val lastMs: Long = 0, val boot: Int = 0) {
    fun wrongAt(onForMs: Long, boot: Int) = PinTries(wrong + 1, onForMs, boot)

    /** How much longer the keypad stays shut. */
    fun waitMs(onForMs: Long, boot: Int): Long {
        if (wrong == 0 || wrong % 5 != 0) return 0
        val wait = (30_000L shl (wrong / 5 - 1).coerceAtMost(5)).coerceAtMost(15 * 60_000L)
        val since = if (boot == this.boot) onForMs - lastMs else onForMs
        return (wait - since).coerceAtLeast(0)
    }

    /** What the lock says while the keypad is shut, or null when it is open. */
    fun waitWords(onForMs: Long, boot: Int): String? {
        val seconds = (waitMs(onForMs, boot) + 999) / 1000
        return when {
            seconds == 0L -> null
            seconds <= 60 -> "Too many tries. Wait $seconds seconds."
            else -> "Too many tries. Wait ${(seconds + 59) / 60} minutes."
        }
    }
}
