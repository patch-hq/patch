package dev.patchhq.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PinTest {
    // Computed by the server's hashPin (node: pbkdf2Sync('2468', 'abcd1234', 100000, 32, 'sha256')).
    private val salt = "abcd1234"
    private val hash = "e22647445b0eb4bd8ff220d2e08db617f4fdff5457b49485f4eaca4e6a420fbd"

    @Test fun hashesTheWayTheServerDoes() = assertEquals(hash, Pin.hash("2468", salt))
    @Test fun acceptsTheRightPin() = assertTrue(Pin.matches("2468", salt, hash))
    @Test fun refusesAWrongPin() = assertFalse(Pin.matches("1111", salt, hash))
}
