package dev.patchhq.app

import java.math.BigInteger
import java.util.Base64

/** What the device check key may sign, and how its public half is written (spec/10 § Device check). */
object CheckMessage {
  const val PREFIX = "patch-check 1\n"
  const val MAX_BYTES = 2048

  /** The bytes to sign, or an error saying why this key must not sign `message`. */
  fun bytesOf(message: String): ByteArray {
    val bytes = message.toByteArray(Charsets.UTF_8)
    require(message.startsWith(PREFIX)) { "not a device check message" }
    require(bytes.size <= MAX_BYTES) { "the device check message is too long" }
    return bytes
  }

  /** `04 ‖ X ‖ Y`, each 32 bytes. */
  fun x963(x: BigInteger, y: BigInteger): ByteArray = byteArrayOf(4) + fixed(x) + fixed(y)

  fun base64url(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

  private fun fixed(n: BigInteger): ByteArray {
    val raw = n.toByteArray().dropWhile { it == 0.toByte() }.toByteArray()
    require(raw.size <= 32) { "a P-256 coordinate is at most 32 bytes" }
    return ByteArray(32 - raw.size) + raw
  }
}
