package dev.patchhq.tv

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import org.json.JSONObject
import java.security.GeneralSecurityException
import java.security.SecureRandom

/** The bedtime the server last told this TV, kept so the lock holds with no network. */
data class TvConfig(
    val start: String,
    val end: String,
    val zone: String,
    val pinSalt: String?,
    val pinHash: String?,
    val serverUnlockedNight: String?,
) {
    companion object {
        fun parse(o: JSONObject): TvConfig {
            val pin = if (o.isNull("pin")) null else o.getJSONObject("pin")
            return TvConfig(
                start = o.getString("bedtimeStart"),
                end = o.getString("bedtimeEnd"),
                zone = o.getString("timeZone"),
                pinSalt = pin?.getString("salt"),
                pinHash = pin?.getString("hash"),
                serverUnlockedNight = if (o.isNull("unlockedNight")) null else o.getString("unlockedNight"),
            )
        }
    }
}

/** Everything the TV app keeps: where it connects, its token, the bedtime and tonight's unlock. */
class Prefs(context: Context) {
    private val p: SharedPreferences = context.getSharedPreferences("patch_tv", Context.MODE_PRIVATE)

    var server: String?
        get() = p.getString("server", null)
        set(v) = p.edit().putString("server", v?.trimEnd('/')).apply()

    var token: String?
        get() = p.getString("token", null)
        set(v) = p.edit().putString("token", v).apply()

    var config: TvConfig?
        get() = p.getString("config", null)?.let { TvConfig.parse(JSONObject(it)) }
        set(v) {
            if (v == null) return
            val o = JSONObject()
                .put("bedtimeStart", v.start)
                .put("bedtimeEnd", v.end)
                .put("timeZone", v.zone)
                .put("pin", if (v.pinSalt == null) JSONObject.NULL else JSONObject().put("salt", v.pinSalt).put("hash", v.pinHash))
                .put("unlockedNight", v.serverUnlockedNight ?: JSONObject.NULL)
            p.edit().putString("config", o.toString()).apply()
        }

    /** The night the PIN was last entered on this TV. */
    var unlockedNight: String?
        get() = p.getString("unlockedNight", null)
        set(v) = p.edit().putString("unlockedNight", v).apply()

    /** True until the server has been told about [unlockedNight]. */
    var unlockPending: Boolean
        get() = p.getBoolean("unlockPending", false)
        set(v) = p.edit().putBoolean("unlockPending", v).apply()

    var serverTime: ServerTime?
        get() = if (p.contains("serverBoot")) ServerTime(p.getInt("serverBoot", 0), p.getLong("serverAtBoot", 0)) else null
        set(v) {
            if (v != null) p.edit().putInt("serverBoot", v.boot).putLong("serverAtBoot", v.atBootMs).apply()
        }

    /** Kept, so starting the app or the TV again gives no fresh tries. */
    var pinTries: PinTries
        get() = PinTries(p.getInt("wrongPins", 0), p.getLong("lastWrongPin", 0), p.getInt("wrongPinBoot", 0))
        set(v) = p.edit().putInt("wrongPins", v.wrong).putLong("lastWrongPin", v.lastMs).putInt("wrongPinBoot", v.boot).apply()

    /** The last thing the updater did, in words; shown on the TV and nothing else. */
    var updateStatus: String
        get() = p.getString("updateStatus", "No update check yet") ?: ""
        set(v) = p.edit().putString("updateStatus", v).apply()

    fun deviceId(): String? = token?.let { deviceIdOf(it) }

    /**
     * This TV's device key, made on first use and kept sealed. One whose seal no
     * longer opens is gone: a new one is made, and the server says to add the TV again.
     */
    fun deviceKey(): DeviceKey = synchronized(keyLock) {
        val held = p.getString("deviceKey", null)?.let {
            try {
                KeySeal.open(it)
            } catch (e: GeneralSecurityException) {
                Log.e("PatchTvPrefs", "this TV's device key cannot be opened: making a new one", e)
                null
            }
        }
        DeviceKey(held ?: ByteArray(32).also(SecureRandom()::nextBytes).also(::keepKey))
    }

    /** Kept before it is used: a key the server knows and this TV has lost would shut it out. */
    private fun keepKey(seed: ByteArray) {
        check(p.edit().putString("deviceKey", KeySeal.seal(seed)).commit()) { "The device key was not saved." }
    }

    private companion object {
        val keyLock = Any()
    }
}
