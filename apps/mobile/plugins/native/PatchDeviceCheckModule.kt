package dev.patchhq.app

import android.app.KeyguardManager
import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.UnrecoverableKeyException
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec

/**
 * The device check key (spec/10 § Device check): an EC P-256 key in the Android Keystore that signs
 * only with the person's fingerprint or screen lock, once per signature, and only a message the
 * server made (CheckMessage). One key per surface id, so a phone paired again starts clean.
 *
 * Every method rejects with a `check_*` code the JS reads; nothing is made up when the platform
 * cannot do it. `status` resolves one of:
 *   none         no key yet; `makeKey` makes it
 *   ready        a key that can sign
 *   invalidated  Android removed the key (screen lock removed or reset). Never replaced here: the
 *                device is removed and allowed again
 *   no_lock      the phone has no screen lock; the person can set one
 *   unsupported  Android 10 and lower cannot bind a key to fingerprint or PIN, or the platform says
 *                it cannot authenticate (`detail`)
 */
class PatchDeviceCheckModule(private val ctx: ReactApplicationContext) :
  ReactContextBaseJavaModule(ctx) {

  companion object {
    private const val STORE = "AndroidKeyStore"
    private const val SIGNATURE = "SHA256withECDSA"
    private const val MADE = "patch_device_check"
    private const val AUTHENTICATORS = BIOMETRIC_STRONG or DEVICE_CREDENTIAL
  }

  override fun getName(): String = "PatchDeviceCheck"

  private class Failure(val code: String, message: String) : Exception(message)

  private fun alias(device: String): String {
    if (device.isEmpty()) throw Failure("check_bad_input", "no device id")
    return "patch-check:$device"
  }

  private fun keyStore(): KeyStore = KeyStore.getInstance(STORE).apply { load(null) }

  private fun made() = ctx.getSharedPreferences(MADE, Context.MODE_PRIVATE)

  private fun privateKey(alias: String): PrivateKey? =
    try {
      keyStore().getKey(alias, null) as PrivateKey?
    } catch (_: UnrecoverableKeyException) {
      null
    }

  private fun state(alias: String): Pair<String, String?> {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return "unsupported" to "Android ${Build.VERSION.RELEASE}"
    if (!ctx.getSystemService(KeyguardManager::class.java).isDeviceSecure) return "no_lock" to null
    val can = BiometricManager.from(ctx).canAuthenticate(AUTHENTICATORS)
    if (can != BiometricManager.BIOMETRIC_SUCCESS) return "unsupported" to "canAuthenticate $can"
    val key = privateKey(alias) ?: return (if (made().getBoolean(alias, false)) "invalidated" else "none") to null
    try {
      Signature.getInstance(SIGNATURE).initSign(key)
    } catch (_: KeyPermanentlyInvalidatedException) {
      return "invalidated" to null
    }
    return "ready" to null
  }

  private fun publicKeyOf(alias: String): String {
    val key = keyStore().getCertificate(alias)?.publicKey as? ECPublicKey ?: throw Failure("check_none", "no key")
    return CheckMessage.base64url(CheckMessage.x963(key.w.affineX, key.w.affineY))
  }

  private fun run(promise: Promise, body: () -> Unit) {
    try {
      body()
    } catch (e: Failure) {
      promise.reject(e.code, e.message)
    } catch (e: IllegalArgumentException) {
      promise.reject("check_bad_input", e.message, e)
    } catch (e: Throwable) {
      promise.reject("check_error", e.message ?: e.javaClass.simpleName, e)
    }
  }

  @ReactMethod
  fun status(device: String, promise: Promise) = run(promise) {
    val (state, detail) = state(alias(device))
    promise.resolve(Arguments.createMap().apply {
      putString("state", state)
      if (detail != null) putString("detail", detail)
    })
  }

  /** Makes the key and resolves its public half (65 bytes, base64url). Refuses unless there is none. */
  @ReactMethod
  fun makeKey(device: String, promise: Promise) = run(promise) {
    val alias = alias(device)
    val (state, _) = state(alias)
    if (state != "none") throw Failure("check_$state", "cannot make a key while it is $state")
    val spec =
      KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
        .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
        .setDigests(KeyProperties.DIGEST_SHA256)
        .setUserAuthenticationRequired(true)
        .setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
        .build()
    KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, STORE).apply { initialize(spec) }.generateKeyPair()
    made().edit().putBoolean(alias, true).commit()
    promise.resolve(publicKeyOf(alias))
  }

  /** Asks for the fingerprint or screen lock, then signs `message`. Resolves `{signature, publicKey}`, both base64url. */
  @ReactMethod
  fun sign(device: String, message: String, reason: String, promise: Promise) = run(promise) {
    val bytes = CheckMessage.bytesOf(message)
    val alias = alias(device)
    val (state, detail) = state(alias)
    if (state != "ready") throw Failure("check_$state", detail ?: "the key is $state")
    val signature = Signature.getInstance(SIGNATURE).apply { initSign(privateKey(alias)) }
    val publicKey = publicKeyOf(alias)
    val current = ctx.currentActivity ?: throw Failure("check_no_activity", "Patch is not on screen")
    val activity = current as? FragmentActivity ?: throw Failure("check_no_activity", "${current.javaClass.name} cannot show the check")
    UiThreadUtil.runOnUiThread {
      val callback =
        object : BiometricPrompt.AuthenticationCallback() {
          override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) =
            run(promise) {
              val signed = result.cryptoObject?.signature ?: throw Failure("check_error", "no signature")
              signed.update(bytes)
              promise.resolve(Arguments.createMap().apply {
                putString("signature", CheckMessage.base64url(signed.sign()))
                putString("publicKey", publicKey)
              })
            }

          override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
            val code =
              when (errorCode) {
                BiometricPrompt.ERROR_USER_CANCELED,
                BiometricPrompt.ERROR_NEGATIVE_BUTTON,
                BiometricPrompt.ERROR_CANCELED -> "check_cancelled"
                BiometricPrompt.ERROR_LOCKOUT,
                BiometricPrompt.ERROR_LOCKOUT_PERMANENT -> "check_locked"
                else -> "check_error"
              }
            promise.reject(code, errString.toString())
          }
        }
      val info =
        BiometricPrompt.PromptInfo.Builder()
          .setTitle("Patch")
          .setDescription(reason)
          .setAllowedAuthenticators(AUTHENTICATORS)
          .build()
      BiometricPrompt(activity, ContextCompat.getMainExecutor(ctx), callback)
        .authenticate(info, BiometricPrompt.CryptoObject(signature))
    }
  }
}
