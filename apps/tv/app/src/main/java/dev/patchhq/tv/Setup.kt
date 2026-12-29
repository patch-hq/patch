package dev.patchhq.tv

import java.net.URI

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
    val plain = origin.startsWith("http://")
    // The token never expires, so it is not sent unencrypted across the internet.
    if (plain && !isPrivateHost(URI(origin).host)) {
        return SetupStep.Refuse("$origin is not encrypted and not on your own network. Use its https address.")
    }
    return SetupStep.Confirm(origin, plain)
}

private val PRIVATE_NAMES = listOf(".local", ".lan", ".home", ".home.arpa", ".internal")
private val PRIVATE_IPV6 = Regex("::1|f[cd][0-9a-f]{2}:.*|fe[89ab][0-9a-f]:.*")

/** Whether [host] is on the user's own network (or their Tailscale one), by its address or a name public DNS never holds. */
private fun isPrivateHost(host: String): Boolean {
    val parts = host.split('.').map { it.toIntOrNull() ?: -1 }
    if (parts.size == 4 && parts.all { it in 0..255 }) {
        val (a, b) = parts
        return a == 10 || a == 127 || (a == 172 && b in 16..31) || (a == 192 && b == 168) ||
            (a == 169 && b == 254) || (a == 100 && b in 64..127)
    }
    if (host.startsWith("[")) return PRIVATE_IPV6.matches(host.trim('[', ']'))
    return '.' !in host || PRIVATE_NAMES.any(host::endsWith)
}
