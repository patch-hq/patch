package dev.patchhq.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class CredentialTest {
    private val key = DeviceKey(ByteArray(32) { 7 })
    private val now = 1_700_000_000L
    private val day = 86_400L

    private fun token(claims: String) = "h.${base64Url("""{"surface_id":"tv1"$claims}""".toByteArray())}.s"
    private fun bound(exp: Long) = token(""","surface_pubkey":"${key.publicKey}","exp":$exp""")

    /** Made by the same seed over @patch/wire's messages with the library the server checks them with. */
    @Test fun theServerReadsWhatThisTvSigns() {
        assertEquals("6kpsY-KcUgq-9VB7Ey7F-ZVHdq6-vnuSQh7qaRRG0iw", key.publicKey)
        assertEquals(
            "1700000000._GQ3Hc26XrZZdvytohe1ErOM_IQ74cih_tnvD6Yi_t3KgqPB9Fzi6g_Mk2kMoaoncPbdX-VCxwcqE8SWOm_4AQ",
            key.requestProof("a.b.c", now),
        )
        assertEquals(
            "keQ9R13PVXva_M2FA6byArPYttzSFYhoxCJ2qAp_1sM0yK2OEJBTf-Ntz68HRSON51k-CAS6_C-nen0MoWCJDw",
            key.renewalProof("a.b.c", now),
        )
        assertEquals(
            "52MJtVoBiKEjlssVI_2t0VZejPyivEmiOKfB1axlblvenYyDOWj1ipanFDrm02V1LdyJhpScITCWVXkNhS60Bw",
            key.bindingProof("a.b.c", now),
        )
    }

    @Test fun theTokenATvWasSetUpWithIsBoundToItsKey() {
        assertEquals(Upkeep.BIND, upkeepOf(token(""), key.publicKey, now))
        assertEquals(Upkeep.BIND, upkeepOf(token(""","surface_pubkey":"another","exp":${now + 90 * day}"""), key.publicKey, now))
    }

    @Test fun aBoundTokenIsRenewedLongBeforeItRunsOutAndAfter() {
        assertEquals(Upkeep.NOTHING, upkeepOf(bound(now + 90 * day), key.publicKey, now))
        assertEquals(Upkeep.RENEW, upkeepOf(bound(now + 44 * day), key.publicKey, now))
        assertEquals(Upkeep.RENEW, upkeepOf(bound(now - day), key.publicKey, now))
    }

    @Test fun theDeviceIsReadFromItsToken() {
        assertEquals("tv1", deviceIdOf(bound(now)))
        assertThrows(Exception::class.java) { deviceIdOf("nonsense") }
    }
}
