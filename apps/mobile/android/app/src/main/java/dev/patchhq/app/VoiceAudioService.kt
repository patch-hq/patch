package dev.patchhq.app

import android.app.Service
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.IBinder
import android.os.PowerManager

/**
 * Foreground service that keeps the voice session alive while the app is
 * backgrounded — required by Android for any app that records audio off-screen
 * (spec/15 ## Native specifics: "Foreground service while voice is active").
 *
 * It holds the call's [TelecomCall], which owns the call's audio: mode, focus,
 * route and Bluetooth link. Nothing here touches them. A paused call (spec/07
 * § Pause) holds the Telecom call, which hands the audio back to everything else,
 * and keeps the service so the call can resume from the background — Android only
 * lets the microphone start again under a service that is already running.
 *
 * The persistent notification ([CallNotification]) is the CONTROL SURFACE for a
 * phone the user is not looking at: it names the mode and carries Mute, a mode
 * switch and End call. Those actions come back to JS through {@link
 * actionListener} so the app state and the notification never disagree — a
 * notification button that only changed the notification would be a lie about
 * what the call is doing.
 *
 * The call itself lives here too, on native threads: [call] is the open
 * attempt's [CallTransport] (socket, microphone, heartbeat echo, playback), so
 * the call keeps going with the screen off, the phone locked or the app in the
 * background (spec/07 § A call keeps going in the background). While a call is
 * not paused the service holds a partial wake lock, so the CPU keeps the
 * socket answered and the call's clock (PatchVoiceAudioServiceModule's timers)
 * running when the screen is off.
 *
 * Started/stopped from JS via PatchVoiceAudioServiceModule. NO FALLBACK: if the
 * platform refuses to promote us to foreground we throw, surfacing the failure
 * rather than silently dropping background audio.
 */
class VoiceAudioService : Service() {
  companion object {
    const val EXTRA_CHAT = "chat"
    const val EXTRA_TITLE = "title"
    const val EXTRA_STARTED_AT = "startedAt"
    const val EXTRA_MODE = "mode"
    const val EXTRA_MUTED = "muted"
    const val EXTRA_PAUSED = "paused"
    const val EXTRA_COST = "cost"
    const val EXTRA_LINE = "line"
    /** True only on the start that opens the call; an update never opens a service. */
    const val EXTRA_FIRST_START = "firstStart"
    const val ACTION_START = "dev.patchhq.app.voice.START"
    /**
     * The notification's own End button. JS tearing the service down is not
     * an action but a plain stopService (the module's stop()), so JS's own
     * teardown never bounces back at it as a fresh end-the-call request.
     */
    const val ACTION_END_FROM_NOTIFICATION = "dev.patchhq.app.voice.END"
    const val ACTION_MUTE = "dev.patchhq.app.voice.MUTE"
    const val ACTION_MODE = "dev.patchhq.app.voice.MODE"
    const val ACTION_RESUME = "dev.patchhq.app.voice.RESUME"

    /**
     * Set by PatchVoiceAudioServiceModule while the React context is alive.
     * The service calls it with the bare action name when the user presses one
     * of the notification's buttons, or Android acts on the call; JS owns what
     * that means.
     */
    @Volatile var actionListener: ((String) -> Unit)? = null

    /** The call is muted: the transport stops sending microphone frames. Set from every start and update. */
    @Volatile var muted: Boolean = false

    /** The open attempt of a voice agent call, while one is open. */
    @Volatile var call: CallTransport? = null

    /** The call as Android knows it, while there is one. */
    @Volatile var telecom: TelecomCall? = null

    /** Close the open attempt, if any. */
    fun closeCall() {
      val c = call
      call = null
      c?.close()
    }
  }

  private var wakeLock: PowerManager.WakeLock? = null
  private var state = CallState()
  private var inForeground = false
  private val notification by lazy { CallNotification(this) }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    // The call lives in this process (the transport, the microphone, the JS that
    // owns the call's state). A service Android restarts after killing the
    // process has none of it — a null intent — and would only be a call
    // notification over nothing. A call is never resumed from here.
    if (intent == null) {
      PatchLog.w("PatchVoiceAudio", "restarted without a call; stopping")
      endService()
      return START_NOT_STICKY
    }
    when (intent.action) {
      ACTION_END_FROM_NOTIFICATION -> {
        // A press on End has to end the CALL, not just the service —
        // otherwise the app is left holding a session with no notification.
        // With no JS alive to end it there is nothing else to end.
        actionListener?.invoke("stop")
        endService()
        return START_NOT_STICKY
      }
      ACTION_MUTE -> {
        actionListener?.invoke("mute")
        return START_NOT_STICKY
      }
      ACTION_MODE -> {
        actionListener?.invoke("mode")
        return START_NOT_STICKY
      }
      ACTION_RESUME -> {
        actionListener?.invoke("resume")
        return START_NOT_STICKY
      }
    }
    // An update that finds no running call (it raced the call ending, and the
    // service was already stopped) would start a fresh service and post a call
    // notification over nothing. Only the opening start makes the call.
    if (!inForeground && !intent.getBooleanExtra(EXTRA_FIRST_START, false)) {
      PatchLog.w("PatchVoiceAudio", "update with no call running; stopping")
      endService()
      return START_NOT_STICKY
    }
    state =
      CallState(
        chat = intent.getStringExtra(EXTRA_CHAT),
        title = intent.getStringExtra(EXTRA_TITLE),
        startedAt = intent.getLongExtra(EXTRA_STARTED_AT, 0),
        mode = intent.getStringExtra(EXTRA_MODE) ?: "call",
        muted = intent.getBooleanExtra(EXTRA_MUTED, false),
        paused = intent.getBooleanExtra(EXTRA_PAUSED, false),
        cost = intent.getStringExtra(EXTRA_COST),
        line = intent.getStringExtra(EXTRA_LINE),
      )
    muted = state.muted
    notification.ensureChannel()
    val held = telecom ?: startTelecomCall()
    held.muted = state.muted
    if (state.paused) {
      held.hold()
      releaseWakeLock()
    } else {
      held.resume()
      acquireWakeLock()
    }
    if (!inForeground) {
      startForeground(CallNotification.ID, notification.build(state))
      inForeground = true
    } else {
      // Already foreground: redraw the notification only. Promoting again would
      // re-check the microphone type, which Android refuses from the background —
      // and headphones going back in resumes a paused call from exactly there.
      notification.update(state)
    }
    return START_NOT_STICKY
  }

  /** Every way the call ends comes here: the notification goes with the service. */
  private fun endService() {
    endTelecomCall()
    closeCall()
    releaseWakeLock()
    inForeground = false
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  override fun onDestroy() {
    endTelecomCall()
    closeCall()
    releaseWakeLock()
    super.onDestroy()
  }

  private fun acquireWakeLock() {
    if (wakeLock != null) return
    val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
    val lock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "patch:voice-call")
    lock.setReferenceCounted(false)
    lock.acquire()
    wakeLock = lock
  }

  private fun releaseWakeLock() {
    wakeLock?.let { if (it.isHeld) it.release() }
    wakeLock = null
  }

  private fun startTelecomCall(): TelecomCall {
    val name = state.title ?: getString(applicationInfo.labelRes)
    val call =
      TelecomCall(
        this,
        onEvent = { event ->
          val listener = actionListener
          when {
            listener != null -> listener.invoke(event)
            // With no JS alive, a hang-up from outside still ends the call.
            event == "stop" -> endService()
          }
        },
        onError = { message ->
          actionListener?.invoke("telecom_failed")
          PatchLog.e("PatchVoiceAudio", message)
        },
      )
    telecom = call
    call.start(name, Uri.parse(CallNotificationText.chatLink(state.chat)))
    return call
  }

  private fun endTelecomCall() {
    telecom?.end()
    telecom = null
  }
}
