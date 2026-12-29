package dev.patchhq.app

import java.math.BigInteger
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class CheckMessageTest {
  private val message = "patch-check 1\naccount a\ndevice d\nchallenge c n\nexpires 1\nfor answer\nsubject abc"

  @Test
  fun aServerMessageIsSignedAsItsBytes() {
    assertArrayEquals(message.toByteArray(Charsets.UTF_8), CheckMessage.bytesOf(message))
  }

  @Test
  fun anythingElseIsRefused() {
    assertThrows(IllegalArgumentException::class.java) { CheckMessage.bytesOf("") }
    assertThrows(IllegalArgumentException::class.java) { CheckMessage.bytesOf("patch-check 2\nx") }
    assertThrows(IllegalArgumentException::class.java) { CheckMessage.bytesOf("hello patch-check 1\n") }
    assertThrows(IllegalArgumentException::class.java) { CheckMessage.bytesOf("patch-check 1") }
  }

  @Test
  fun aMessageTooLongIsRefused() {
    CheckMessage.bytesOf(CheckMessage.PREFIX + "a".repeat(CheckMessage.MAX_BYTES - CheckMessage.PREFIX.length))
    assertThrows(IllegalArgumentException::class.java) {
      CheckMessage.bytesOf(CheckMessage.PREFIX + "a".repeat(CheckMessage.MAX_BYTES))
    }
  }

  @Test
  fun theSizeIsInBytesNotCharacters() {
    assertThrows(IllegalArgumentException::class.java) {
      CheckMessage.bytesOf(CheckMessage.PREFIX + "é".repeat(CheckMessage.MAX_BYTES / 2))
    }
  }

  @Test
  fun aPublicKeyIs65BytesWithShortCoordinatesPadded() {
    val key = CheckMessage.x963(BigInteger.ONE, BigInteger.valueOf(256))
    assertEquals(65, key.size)
    assertEquals(4, key[0].toInt())
    assertEquals(1, key[32].toInt())
    assertEquals(1, key[63].toInt())
    assertEquals(0, key[64].toInt())
  }

  @Test
  fun aCoordinateWithASignByteIsNotLongerThan32Bytes() {
    val high = BigInteger(1, ByteArray(32) { 0xff.toByte() })
    assertEquals(65, CheckMessage.x963(high, high).size)
  }

  @Test
  fun base64urlHasNoPaddingOrPlusOrSlash() {
    assertEquals("-_8", CheckMessage.base64url(byteArrayOf(0xfb.toByte(), 0xff.toByte())))
  }
}
