package dev.patchhq.tv

import java.net.URI

/**
 * The origin of an address, as `scheme://host[:port]` with a default port left
 * out: the form a WebView's origin rules take and the form it reports a
 * frame's origin in. Throws on anything that has no origin of that kind, which
 * includes the `null` a sandboxed frame reports.
 */
fun originOf(address: String): String {
    val uri = URI(address)
    val scheme = requireNotNull(uri.scheme) { "No scheme in $address" }.lowercase()
    val host = requireNotNull(uri.host) { "No host in $address" }.lowercase()
    val defaultPort = when (scheme) {
        "https" -> 443
        "http" -> 80
        else -> throw IllegalArgumentException("Not an http or https address: $address")
    }
    return if (uri.port == -1 || uri.port == defaultPort) "$scheme://$host" else "$scheme://$host:${uri.port}"
}
