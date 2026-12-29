package dev.patchhq.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ConnectionTest {
    @Test fun aRefusedTokenIsFinal() =
        assertEquals("The server refused this TV's token. Add the TV again in Patch settings.", finalClose(4401, "unauthorised"))

    @Test fun aRevokedTokenIsFinal() =
        assertEquals("The server refused this TV's token. Add the TV again in Patch settings.", finalClose(4401, "revoked"))

    @Test fun aServerFaultCheckingTheTokenDialsAgain() = assertNull(finalClose(4401, "auth error"))

    @Test fun aTokenThatRanOutIsRenewedNotRefused() = assertNull(finalClose(4401, "credential expired"))

    @Test fun anotherConnectionIsFinal() = assertEquals("This TV is connected somewhere else.", finalClose(4409, "replaced"))

    @Test fun aDroppedLinkDialsAgain() = assertNull(finalClose(1006, ""))
}
