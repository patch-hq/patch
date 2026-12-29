package dev.patchhq.tv

import android.util.Log
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException
import java.util.Base64

/** The header a call or a connection carries its proof in (`DEVICE_PROOF_HEADER` in @patch/wire). */
internal const val PROOF_HEADER = "x-patch-device-proof"

/** Renewed with this long left, so a TV that is on now and then never meets the end of its token. */
private const val RENEW_WITH_LEFT_SECONDS = 45L * 24 * 60 * 60

internal enum class Upkeep { NOTHING, BIND, RENEW }

/** What a token says of itself. Throws when it is not a token. */
internal fun claimsOf(token: String): JSONObject {
    val payload = token.split('.').getOrNull(1) ?: error("The token is not a device token.")
    return JSONObject(String(Base64.getUrlDecoder().decode(payload)))
}

/** The surface id inside a device token: the TV's fixed identity (spec/10). */
internal fun deviceIdOf(token: String): String = claimsOf(token).getString("surface_id")

/** The token a TV is set up with is bound to no key and never runs out: bound to this one it does, and is renewed. */
internal fun upkeepOf(token: String, publicKey: String, now: Long): Upkeep {
    val claims = claimsOf(token)
    return when {
        !claims.has("exp") || claims.optString("surface_pubkey") != publicKey -> Upkeep.BIND
        claims.getLong("exp") - now < RENEW_WITH_LEFT_SECONDS -> Upkeep.RENEW
        else -> Upkeep.NOTHING
    }
}

/** The TV's token and the key that shows it is this TV's (spec/10 § Renewal, § Proof of the device key). */
class Credential(private val prefs: Prefs) {
    /** Null on a TV that cannot keep one: the server takes its token alone, as long as it has never seen a key. */
    private val key: DeviceKey? by lazy {
        try {
            prefs.deviceKey()
        } catch (e: Exception) {
            Log.e(TAG, "this TV cannot keep a device key", e)
            null
        }
    }

    /** What the TV shows the server: its token, and the proof made with its key just now. */
    data class Shown(val token: String, val proof: String?)

    fun show(): Shown? = prefs.token?.let { Shown(it, key?.requestProof(it, now())) }

    /** Binds the token to this TV's key, or renews it when it is due. Waits for the server; false when a token that was due is not replaced. */
    @Synchronized
    fun keep(server: String): Boolean {
        val key = key ?: return true
        val token = prefs.token ?: return true
        val at = now()
        val upkeep = upkeepOf(token, key.publicKey, at)
        val (path, body) = when (upkeep) {
            Upkeep.NOTHING -> return true
            Upkeep.BIND -> "device-key" to JSONObject().put("publicKey", key.publicKey).put("signature", key.bindingProof(token, at))
            Upkeep.RENEW -> "renew" to JSONObject().put("credential", token).put("signature", key.renewalProof(token, at))
        }
        val request = Request.Builder().url("$server/api/auth/$path")
            .header("Authorization", "Bearer $token")
            .header(PROOF_HEADER, key.requestProof(token, at))
            .post(body.put("at", at).toString().toRequestBody("application/json".toMediaType()))
            .build()
        try {
            client.newCall(request).execute().use { res ->
                if (!res.isSuccessful) {
                    Log.w(TAG, "$path refused: ${res.code}")
                    return false
                }
                val fresh = JSONObject(requireNotNull(res.body).string()).getString("credential")
                // One set up meanwhile is the newer one.
                if (prefs.token == token) prefs.token = fresh
                return true
            }
        } catch (e: IOException) {
            Log.w(TAG, "$path: no answer", e)
            return false
        }
    }

    private fun now(): Long = System.currentTimeMillis() / 1000

    private companion object {
        const val TAG = "PatchTvCredential"
        val client = OkHttpClient()
    }
}
