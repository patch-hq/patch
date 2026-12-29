package dev.patchhq.tv

/** The wrong PINs entered since the last right one, the latest at [lastMs]. Every fifth shuts the keypad, for longer each time. */
data class PinTries(val wrong: Int = 0, val lastMs: Long = 0) {
    fun wrongAt(nowMs: Long) = PinTries(wrong + 1, nowMs)

    /** How much longer the keypad stays shut. */
    fun waitMs(nowMs: Long): Long {
        if (wrong == 0 || wrong % 5 != 0) return 0
        val wait = (30_000L shl (wrong / 5 - 1).coerceAtMost(5)).coerceAtMost(15 * 60_000L)
        val since = nowMs - lastMs
        return if (since in 0 until wait) wait - since else 0
    }

    /** What the lock says while the keypad is shut, or null when it is open. */
    fun waitWords(nowMs: Long): String? {
        val seconds = (waitMs(nowMs) + 999) / 1000
        return when {
            seconds == 0L -> null
            seconds <= 60 -> "Too many tries. Wait $seconds seconds."
            else -> "Too many tries. Wait ${(seconds + 59) / 60} minutes."
        }
    }
}
