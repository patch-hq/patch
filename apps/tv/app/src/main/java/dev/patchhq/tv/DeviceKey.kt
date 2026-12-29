package dev.patchhq.tv

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import com.google.crypto.tink.subtle.Ed25519Sign
import java.security.KeyStore
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal fun base64Url(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

/**
 * This TV's device key (spec/10 § Proof of the device key): only its public
 * half is ever sent. The messages it signs are the ones @patch/wire builds.
 */
class DeviceKey(private val seed: ByteArray) {
    val publicKey: String = base64Url(Ed25519Sign.KeyPair.newKeyPairFromSeed(seed).publicKey)

    private fun sign(message: String): String = base64Url(Ed25519Sign(seed).sign(message.toByteArray()))

    /** What a call or a connection with [token] carries to show it is from this TV. [at] is unix seconds. */
    fun requestProof(token: String, at: Long): String = "$at.${sign("patch-request\n$token\n$at")}"

    fun renewalProof(token: String, at: Long): String = sign("patch-renew\n$token\n$at")

    fun bindingProof(token: String, at: Long): String = sign("patch-device-key\n$token\n$publicKey\n$at")
}

/** Seals the device key with one Android Keystore holds and never gives out, so a copy of the app's files cannot sign. */
internal object KeySeal {
    private const val ALIAS = "patch_tv_device_key"
    private const val STORE = "AndroidKeyStore"
    private const val IV_BYTES = 12

    fun seal(bytes: ByteArray): String {
        val cipher = cipher().apply { init(Cipher.ENCRYPT_MODE, key()) }
        return base64Url(cipher.iv + cipher.doFinal(bytes))
    }

    fun open(sealed: String): ByteArray {
        val raw = Base64.getUrlDecoder().decode(sealed)
        val cipher = cipher().apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, raw, 0, IV_BYTES)) }
        return cipher.doFinal(raw, IV_BYTES, raw.size - IV_BYTES)
    }

    private fun cipher(): Cipher = Cipher.getInstance("AES/GCM/NoPadding")

    private fun key(): SecretKey {
        val held = KeyStore.getInstance(STORE).apply { load(null) }.getKey(ALIAS, null)
        if (held != null) return held as SecretKey
        val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE).apply { init(spec) }.generateKey()
    }
}
