package dev.patchhq.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class OriginTest {
    @Test fun dropsThePath() = assertEquals("https://patch.example", originOf("https://patch.example/app/screen.html"))
    @Test fun keepsAPortThatIsNotTheDefault() = assertEquals("http://192.168.1.20:8787", originOf("http://192.168.1.20:8787"))
    @Test fun dropsTheDefaultPort() = assertEquals("https://patch.example", originOf("https://patch.example:443"))
    @Test fun lowersTheCase() = assertEquals("https://patch.example", originOf("HTTPS://Patch.Example"))
    @Test fun keepsAnIpv6HostInItsBrackets() = assertEquals("http://[::1]:8787", originOf("http://[::1]:8787"))

    @Test fun aSandboxedFramesOriginIsRefused() {
        assertThrows(IllegalArgumentException::class.java) { originOf("null") }
    }

    @Test fun anotherSchemeIsRefused() {
        assertThrows(IllegalArgumentException::class.java) { originOf("file:///sdcard/page.html") }
    }
}
