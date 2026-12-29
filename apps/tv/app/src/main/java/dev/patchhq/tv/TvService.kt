package dev.patchhq.tv

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import androidx.core.content.ContextCompat
import org.json.JSONObject
import kotlin.concurrent.thread

/**
 * The Patch TV app's one long-lived part (spec/16 § TV). It holds the control
 * socket (so the TV is reachable while another app is on screen), runs the
 * commands the server sends, keeps the bedtime (standby at the start, the PIN
 * lock if the TV is woken) from the config it last stored, and updates the app.
 */
class TvService : Service() {
    private val main = Handler(Looper.getMainLooper())
    private lateinit var prefs: Prefs
    private lateinit var credential: Credential
    private lateinit var controller: Controller
    private lateinit var power: PowerManager
    private lateinit var overlay: LockOverlay
    private var connection: Connection? = null
    private var connectedWith: Pair<String, String>? = null
    private var online = false
    private var lastActive: Boolean? = null
    /** The page last brought to the front; null until the first screen frame has been seen. */
    private var lastFocus: String? = null
    private var seenScreen = false

    override fun onCreate() {
        super.onCreate()
        instance = this
        prefs = Prefs(this)
        credential = Credential(prefs)
        controller = Controller(this)
        power = getSystemService(Context.POWER_SERVICE) as PowerManager
        overlay = LockOverlay(this, ::tryPin, ::unlocked) { prefs.pinTries.waitWords(SystemClock.elapsedRealtime(), bootCount()) }
        val channel = NotificationChannel("patch_tv", "Patch TV", NotificationManager.IMPORTANCE_MIN)
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        startForeground(
            1,
            Notification.Builder(this, "patch_tv").setSmallIcon(R.drawable.ic_launcher).setContentTitle("Patch TV").build(),
        )
        registerReceiver(
            object : BroadcastReceiver() {
                override fun onReceive(c: Context, i: Intent) = enforce()
            },
            IntentFilter(Intent.ACTION_SCREEN_ON),
            Context.RECEIVER_NOT_EXPORTED,
        )
        main.post(tick)
        main.post(updateCheck)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        connect()
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        connection?.stop()
        main.removeCallbacksAndMessages(null)
        overlay.hide()
        lockShown = false
        if (instance === this) instance = null
        super.onDestroy()
    }

    /** Connect with what is set up; an existing connection to the same server as the same TV is left alone. */
    private fun connect() {
        val server = prefs.server
        val deviceId = prefs.deviceId()
        if (server == null || deviceId == null) {
            say("Not set up: run the Patch TV setup steps.")
            return
        }
        if (connectedWith == server to deviceId && connection != null) return
        connection?.stop()
        connectedWith = server to deviceId
        connection = Connection(server, credential, deviceId, ::onFrame, ::onState).also { it.start() }
    }

    private fun onState(isOnline: Boolean, text: String) {
        online = isOnline
        say(if (isOnline) "" else text)
        if (isOnline) sendPendingUnlock()
    }

    /** What the person at the TV can read: only ever a problem. */
    private fun say(text: String) {
        status = text
        sink?.invoke("window.patchStatus && window.patchStatus(${JSONObject.quote(text)})")
    }

    private fun onFrame(frame: JSONObject) {
        when (frame.getString("type")) {
            "tv_config" -> {
                prefs.config = TvConfig.parse(frame)
                // A server older than this field sends none.
                if (frame.has("now")) {
                    prefs.serverTime = ServerTime(bootCount(), frame.getLong("now") - SystemClock.elapsedRealtime())
                }
                enforce()
            }
            "tv_command" -> runCommand(frame)
            "screen" -> {
                lastScreen = frame.toString()
                push(frame)
                val focus = if (frame.isNull("focus")) null else frame.getString("focus")
                // The first frame after connecting only says what is already there; a page is brought forward when it changes.
                if (seenScreen && focus != null && focus != lastFocus && !lockShown) bringToFront()
                seenScreen = true
                lastFocus = focus
            }
            "timers" -> {
                lastTimers = frame.toString()
                push(frame)
                val timers = frame.getJSONArray("timers")
                val ringing = (0 until timers.length()).any { timers.getJSONObject(it).getString("state") == "ringing" }
                if (ringing && !lockShown) bringToFront()
            }
            "error" -> say(frame.getString("message"))
        }
    }

    private fun runCommand(frame: JSONObject) {
        val reply = JSONObject().put("type", "tv_result").put("requestId", frame.getString("requestId"))
        try {
            val message = when (frame.getString("action")) {
                "status" -> controller.status()
                "open" -> controller.open(frame.getString("target"))
                "control" -> controller.control(frame.getString("command"), if (frame.has("value")) frame.getDouble("value") else null)
                else -> error("${frame.getString("action")} is not a TV action.")
            }
            reply.put("ok", true).put("message", message)
        } catch (e: Exception) {
            reply.put("ok", false).put("message", e.message ?: e.toString())
        }
        connection?.send(reply)
    }

    // --- the display ---------------------------------------------------------

    private fun push(frame: JSONObject) {
        sink?.invoke("window.patchFrame && window.patchFrame(${JSONObject.quote(frame.toString())})")
    }

    private fun bringToFront() {
        startActivity(
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT),
        )
    }

    /** A frame from the display page itself (a closed tab, a stopped timer). */
    fun sendFrame(frame: JSONObject) {
        connection?.send(frame)
    }

    // --- bedtime -------------------------------------------------------------

    private val tick = object : Runnable {
        override fun run() {
            enforce()
            main.postDelayed(this, 10_000)
        }
    }

    private fun bootCount() = Settings.Global.getInt(contentResolver, Settings.Global.BOOT_COUNT)

    private fun now(): Long =
        ServerTime.now(prefs.serverTime, bootCount(), SystemClock.elapsedRealtime(), System.currentTimeMillis())

    private fun tryPin(pin: String): Boolean {
        val c = prefs.config
        val salt = c?.pinSalt
        val hash = c?.pinHash
        val right = salt != null && hash != null && Pin.matches(pin, salt, hash)
        prefs.pinTries = if (right) PinTries() else prefs.pinTries.wrongAt(SystemClock.elapsedRealtime(), bootCount())
        return right
    }

    private fun unlocked() {
        val c = prefs.config ?: return
        val night = Bedtime.state(now(),c.zone, c.start, c.end).night
        prefs.unlockedNight = night
        prefs.unlockPending = true
        lockShown = false
        sendPendingUnlock()
    }

    private fun sendPendingUnlock() {
        val night = prefs.unlockedNight ?: return
        if (!prefs.unlockPending) return
        val sent = connection?.send(JSONObject().put("type", "tv_unlocked").put("night", night)) ?: false
        if (sent) prefs.unlockPending = false
    }

    /** Apply the bedtime to the TV as it is now. Runs on a timer, when the TV wakes and when the config changes. */
    private fun enforce() {
        val c = prefs.config ?: return
        val s = try {
            Bedtime.state(now(),c.zone, c.start, c.end)
        } catch (e: Exception) {
            say("The bedtime is not usable: ${e.message}")
            return
        }
        val wasActive = lastActive
        lastActive = s.active
        val unlocked = prefs.unlockedNight == s.night || c.serverUnlockedNight == s.night
        if (!s.active || unlocked || !power.isInteractive) {
            hideLock()
            return
        }
        if (wasActive == false) {
            // Bedtime has just begun with the TV on: standby, and the lock waits for it to be woken.
            try {
                LockAccessibility.standby()
                hideLock()
                return
            } catch (e: Exception) {
                say(e.message ?: "Could not put the TV on standby.")
            }
        }
        showLock(c)
    }

    private fun showLock(c: TvConfig) {
        lockShown = true
        overlay.show(if (c.pinHash == null) "No PIN is set in Patch settings, so this TV cannot be unlocked." else "Enter the PIN to watch.")
    }

    private fun hideLock() {
        overlay.hide()
        lockShown = false
    }

    /** Another window took the screen: draw the lock over it again. */
    fun keepLockOnTop() {
        if (overlay.isShown) overlay.bringBack()
    }

    // --- updates, and the token's upkeep ---------------------------------------

    private val updateCheck = object : Runnable {
        override fun run() {
            thread {
                prefs.server?.let(credential::keep)
                SelfUpdater.check(this@TvService, prefs)
            }
            main.postDelayed(this, 6 * 3600_000L)
        }
    }

    companion object {
        @Volatile var instance: TvService? = null
        @Volatile var lockShown = false
        @Volatile var status = ""
        @Volatile var lastScreen: String? = null
        @Volatile var lastTimers: String? = null

        /** The display page, when it is on screen: JavaScript to run in it. */
        @Volatile var sink: ((String) -> Unit)? = null

        fun start(context: Context) {
            ContextCompat.startForegroundService(context, Intent(context, TvService::class.java))
        }

        /** The display page has just loaded: hand it what it should already be showing. */
        fun replay() {
            lastScreen?.let { sink?.invoke("window.patchFrame && window.patchFrame(${JSONObject.quote(it)})") }
            lastTimers?.let { sink?.invoke("window.patchFrame && window.patchFrame(${JSONObject.quote(it)})") }
            sink?.invoke("window.patchStatus && window.patchStatus(${JSONObject.quote(status)})")
        }
    }
}
