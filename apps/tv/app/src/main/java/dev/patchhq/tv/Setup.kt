package dev.patchhq.tv

/** What to do with a server and token handed to [SetupActivity], which any app on the TV can start. */
sealed interface SetupStep {
    /** Already set up with exactly this. */
    object Unchanged : SetupStep

    /**
     * Only someone at the TV may allow it, having read [server], a first setup included: nothing
     * tells the setup command from another app. [plain] when the address is not encrypted.
     */
    data class Confirm(val server: String, val plain: Boolean) : SetupStep

    data class Refuse(val why: String) : SetupStep
}

fun setupStep(currentServer: String?, currentToken: String?, server: String, token: String): SetupStep {
    // The origin is what is shown: it drops the path and any `user@` written to look like another host.
    val origin = try {
        originOf(server)
    } catch (e: Exception) {
        return SetupStep.Refuse("$server is not a server address.")
    }
    if (currentServer == server.trimEnd('/') && currentToken == token) return SetupStep.Unchanged
    return SetupStep.Confirm(origin, plain = origin.startsWith("http://"))
}
