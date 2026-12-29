package dev.patchhq.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SetupTest {
    private fun onSetUpTv(server: String, token: String = "t1") = setupStep("https://patch.example", "t1", server, token)

    @Test fun aSetUpTvAsksBeforeTakingAnotherServer() =
        assertEquals(SetupStep.Confirm("https://other.example", false), onSetUpTv("https://other.example/x", "t2"))

    @Test fun andBeforeTakingAnotherTokenForTheSameServer() =
        assertEquals(SetupStep.Confirm("https://patch.example", false), onSetUpTv("https://patch.example", "t2"))

    @Test fun theNameShownIsTheHostNotWhatIsWrittenBeforeIt() =
        assertEquals(SetupStep.Confirm("https://evil.example", false), onSetUpTv("https://patch.example@evil.example"))

    @Test fun theSameSetupAgainChangesNothing() =
        assertEquals(SetupStep.Unchanged, onSetUpTv("https://patch.example/"))

    @Test fun aFirstSetupIsAskedAboutToo() =
        assertEquals(SetupStep.Confirm("https://patch.example", false), setupStep(null, null, "https://patch.example", "t1"))

    @Test fun aFirstSetupOverAnUnencryptedAddressSaysSo() =
        assertEquals(SetupStep.Confirm("http://192.168.1.20:8787", true), setupStep(null, null, "http://192.168.1.20:8787", "t1"))

    @Test fun theTokenIsNeverSentUnencryptedAcrossTheInternet() {
        val servers = listOf(
            "http://patch.example", "http://203.0.113.7:8787", "http://172.32.0.1", "http://100.128.0.1",
            "http://10.0.0.1.evil.example", "http://[2001:db8::1]",
        )
        for (server in servers) assertTrue(server, setupStep(null, null, server, "t1") is SetupStep.Refuse)
    }

    @Test fun anAddressOnTheHomeNetworkIsStillAllowed() {
        val servers = listOf(
            "http://10.0.0.5", "http://172.16.0.1:8787", "http://100.100.1.2", "http://nas:8787",
            "http://patch.local", "http://[fd00::1]:8787",
        )
        for (server in servers) assertEquals(SetupStep.Confirm(server, true), setupStep(null, null, server, "t1"))
    }

    @Test fun anAddressTheTvWouldOpenAsAnotherIsRefused() {
        val servers = listOf(
            "http://0127.0.0.1", "http://010.1.1.1", "http://0172.016.0.1", "http://0100.0100.0.1", "http://167837953",
            "http://10.1", "http://10.0.0.1.", "https://0127.0.0.1", "https://300.1.1.1",
        )
        for (server in servers) assertTrue(server, setupStep(null, null, server, "t1") is SetupStep.Refuse)
    }

    @Test fun aTvAlreadySetUpOnAnyAddressKeepsIt() =
        assertEquals(SetupStep.Unchanged, setupStep("http://patch.example", "t1", "http://patch.example", "t1"))

    @Test fun whatIsNotAnAddressIsRefused() {
        assertTrue(onSetUpTv("patch.example") is SetupStep.Refuse)
        assertTrue(onSetUpTv("file:///sdcard/x") is SetupStep.Refuse)
    }
}
