package dev.patchhq.tv

import android.content.Context
import android.content.SharedPreferences
import android.util.Base64
import org.json.JSONObject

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

    /** The last thing the updater did, in words; shown on the TV and nothing else. */
    var updateStatus: String
        get() = p.getString("updateStatus", "No update check yet") ?: ""
        set(v) = p.edit().putString("updateStatus", v).apply()

    /** The surface id inside the device token: this TV's fixed identity (spec/10). */
    fun deviceId(): String? = token?.let { deviceIdOf(it) }

    companion object {
        fun deviceIdOf(token: String): String {
            val payload = token.split('.').getOrNull(1) ?: error("The token is not a device token.")
            val json = String(Base64.decode(payload, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP))
            return JSONObject(json).getString("surface_id")
        }
    }
}
