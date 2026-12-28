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

    @Test fun whatIsNotAnAddressIsRefused() {
        assertTrue(onSetUpTv("patch.example") is SetupStep.Refuse)
        assertTrue(onSetUpTv("file:///sdcard/x") is SetupStep.Refuse)
    }
}
