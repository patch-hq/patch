package dev.patchhq.app

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.telecom.DisconnectCause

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
 * An agent's call rings here too (spec/15 § Incoming call): [ring] starts the
 * service with the ring's notification ([RingNotification]) and an incoming
 * [TelecomCall]. Answer answers that same Telecom call, which then carries the
 * call when JS starts it; Decline and a ring that ends otherwise end it. A ring
 * reaches this from the app's push receiver with no JS running, and from JS when
 * the host's record of it arrives over the live connection: both go through
 * [ring], which rings once per call.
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
    const val ACTION_PAUSE = "dev.patchhq.app.voice.PAUSE"
    const val ACTION_RING = "dev.patchhq.app.voice.RING"
    const val ACTION_ANSWER = "dev.patchhq.app.voice.ANSWER"
    const val ACTION_DECLINE = "dev.patchhq.app.voice.DECLINE"
    const val ACTION_RING_END = "dev.patchhq.app.voice.RING_END"
    const val EXTRA_CALL_ID = "callId"
    const val EXTRA_REASON = "reason"
    private const val TAG = "PatchRing"

    /** A ring stops by itself a little after the host's 30 s, so it cannot outlive its call. */
    const val RING_MS = 35_000L
    /** An answered ring whose call JS has not started by then is ended, and said so. */
    const val ANSWERED_WAIT_MS = 60_000L

    /** The ring up now and the rings that have finished: one book for the whole process. */
    val rings = RingBook()

    /**
     * Told when a ring is answered or declined, while JS is alive (set by
     * PatchVoiceAudioServiceModule): ("answer" | "decline", ring).
     */
    @Volatile var ringListener: ((String, Ring) -> Unit)? = null

    /**
     * Ring for an agent's call, unless this call has rung already or another ring
     * is up. Called from the push receiver and from JS.
     */
    fun ring(ctx: Context, ring: Ring): Boolean {
      synchronized(rings) {
        if (!rings.shouldRing(ring.callId)) {
          PatchLog.i(TAG, "ring ${ring.callId}: already rung or another ring is up")
          return false
        }
        val overCall = telecom != null
        // An agent's call rings over a paused call, never over a live one (spec/07 § Pause).
        if (overCall && !callPaused) {
          PatchLog.i(TAG, "ring ${ring.callId}: a call is live here; not ringing over it")
          return false
        }
        rings.start(ring.copy(overCall = overCall))
        val intent =
          Intent(ctx, VoiceAudioService::class.java).apply {
            action = ACTION_RING
            putExtra(EXTRA_CALL_ID, ring.callId)
          }
        // A ring over a call goes to the service that is already up; otherwise it starts one.
        if (overCall) ctx.startService(intent) else ctx.startForegroundService(intent)
        PatchLog.i(TAG, "ring ${ring.callId} for chat ${ring.chatId}${if (overCall) " over a call" else ""}")
        return true
      }
    }

    /** A ring is over elsewhere (answered on another device, declined, rung out): stop it here. */
    fun endRing(ctx: Context, callId: String) {
      synchronized(rings) {
        if (rings.ringing(callId) == null) {
          rings.finish(callId)
          return
        }
      }
      ctx.startService(
        Intent(ctx, VoiceAudioService::class.java).apply {
          action = ACTION_RING_END
          putExtra(EXTRA_CALL_ID, callId)
        }
      )
    }

    /**
     * Set by PatchVoiceAudioServiceModule while the React context is alive.
     * The service calls it with the bare action name when the user presses one
     * of the notification's buttons, or Android acts on the call; JS owns what
     * that means.
     */
    @Volatile var actionListener: ((String) -> Unit)? = null

    /** The call is muted: the transport stops sending microphone frames. Set from every start and update. */
    @Volatile var muted: Boolean = false

    /** The call this service holds is paused: an agent's call may ring over it. */
    @Volatile var callPaused: Boolean = false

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
  private val ringNotification by lazy { RingNotification(this) }
  private val mediaButton by lazy { CallMediaButton(this) { actionListener?.invoke("resume") } }
  private val handler = Handler(Looper.getMainLooper())
  /** The ring's own clock: rung out, or answered and never started. */
  private var ringDeadline: Runnable? = null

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
      ACTION_PAUSE -> {
        actionListener?.invoke("pause")
        return START_NOT_STICKY
      }
      ACTION_RING -> {
        startRing(intent.getStringExtra(EXTRA_CALL_ID))
        return START_NOT_STICKY
      }
      ACTION_ANSWER -> {
        answerRing(intent.getStringExtra(EXTRA_CALL_ID))
        return START_NOT_STICKY
      }
      ACTION_DECLINE -> {
        declineRing(intent.getStringExtra(EXTRA_CALL_ID))
        return START_NOT_STICKY
      }
      ACTION_RING_END -> {
        intent.getStringExtra(EXTRA_CALL_ID)?.let { stopRing(it, "ended elsewhere") }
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
    callPaused = state.paused
    notification.ensureChannel()
    // JS has started the call a ring was answered for: the ring's Telecom call carries it.
    val answered = synchronized(rings) { rings.current?.takeIf { it.answered && !it.overCall } }
    if (answered != null) {
      cancelRingDeadline()
      synchronized(rings) { rings.finish(answered.callId) }
    } else {
      // A call started while a ring is up (not over a call) replaces the ring: it is declined,
      // and its Telecom call goes, so the new call registers its own.
      synchronized(rings) { rings.current?.takeIf { !it.overCall } }?.let {
        PatchLog.i(TAG, "a call started while ${it.callId} rang; declining the ring")
        tellJs("decline", it)
        dropRing(it, DisconnectCause.REJECTED)
      }
    }
    val held = telecom ?: startTelecomCall()
    held.muted = state.muted
    if (state.paused) {
      held.hold()
      releaseWakeLock()
    } else {
      held.resume()
      acquireWakeLock()
    }
    mediaButton.paused(state.paused)
    if (!inForeground) {
      startForeground(
        CallNotification.ID,
        notification.build(state),
        ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE,
      )
      inForeground = true
    } else if (answered != null) {
      // Up for the ring (a phone call, no microphone): now the call, it takes the microphone too.
      // The app is on screen — the ring was answered into it — which Android needs for this.
      startForeground(
        CallNotification.ID,
        notification.build(state),
        ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE,
      )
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
    callPaused = false
    endTelecomCall()
    closeCall()
    releaseWakeLock()
    inForeground = false
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  override fun onDestroy() {
    // A ring outlives nothing: with its service gone it is over, and said so.
    synchronized(rings) { rings.current }?.let {
      PatchLog.w(TAG, "the voice service stopped while ${it.callId} rang; the ring ends")
      dropRing(it, DisconnectCause.MISSED)
    }
    cancelRingDeadline()
    endTelecomCall()
    closeCall()
    releaseWakeLock()
    mediaButton.release()
    super.onDestroy()
  }

  /** Show the ring and register it with Android as an incoming call. */
  private fun startRing(callId: String?) {
    val ring = synchronized(rings) { callId?.let { rings.ringing(it) } }
    if (ring == null) {
      PatchLog.w(TAG, "ring $callId is no longer up; not ringing")
      if (!inForeground) stopSelf()
      return
    }
    if (!ringNotification.canRingFullScreen()) {
      PatchLog.w(TAG, "ring ${ring.callId}: full-screen ringing is not allowed; it rings as a heads-up only")
    }
    armRingDeadline(ring.callId, RING_MS, "rang out")
    if (ring.overCall) {
      ringNotification.showOverCall(ring)
      return
    }
    // Only a phone call: there is no microphone to hold while it rings, and none may start from here.
    startForeground(
      CallNotification.ID,
      ringNotification.build(ring),
      ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL,
    )
    inForeground = true
    state = CallState(chat = ring.chatId, title = ring.title)
    val call = telecomCall()
    telecom = call
    call.ring(ring.title, Uri.parse(CallNotificationText.chatLink(ring.chatId)))
  }

  /**
   * Answer the ring: its Telecom call is answered now, so the ringing stops and
   * the call starts on the output Android chose, and the notification reads as a
   * call connecting until JS has started it. JS is told; one starting up asks
   * ([PatchVoiceAudioServiceModule.answeredRing]).
   */
  private fun answerRing(callId: String?) {
    val ring = synchronized(rings) { callId?.let { rings.answered(it) } }
    if (ring == null) {
      PatchLog.w(TAG, "answer for $callId, which is not ringing")
      return
    }
    PatchLog.i(TAG, "ring ${ring.callId} answered")
    if (ring.overCall) {
      // The call this phone holds is replaced by the answered one, which JS starts afresh.
      ringNotification.cancelOverCall()
      cancelRingDeadline()
      synchronized(rings) { rings.finish(ring.callId) }
      tellJs("answer", ring)
      return
    }
    telecom?.answer()
    armRingDeadline(ring.callId, ANSWERED_WAIT_MS, "answered, but the app never started the call")
    state = state.copy(startedAt = System.currentTimeMillis(), line = "Connecting…")
    notification.ensureChannel()
    notification.update(state)
    tellJs("answer", ring)
  }

  /** Decline the ring: it ends here and the host is told, which ends it everywhere and tells the agent. */
  private fun declineRing(callId: String?) {
    val ring = synchronized(rings) { callId?.let { rings.ringing(it) } }
    if (ring == null) {
      PatchLog.w(TAG, "decline for $callId, which is not ringing")
      return
    }
    PatchLog.i(TAG, "ring ${ring.callId} declined")
    // Told before the ring ends, while this service still holds the foreground.
    tellJs("decline", ring)
    finishRing(ring, DisconnectCause.REJECTED)
  }

  /** The ring stops without an answer here: rung out, or over on another device. */
  private fun stopRing(callId: String, why: String) {
    val ring = synchronized(rings) { rings.ringing(callId) }
    if (ring == null) {
      synchronized(rings) { rings.finish(callId) }
      return
    }
    if (ring.answered && why == "ended elsewhere") {
      // Answered here, so the host's ring ending is this answer arriving: the call carries on.
      return
    }
    PatchLog.i(TAG, "ring $callId stopped: $why")
    if (ring.answered) PatchLog.e(TAG, "ring $callId: $why")
    finishRing(ring, DisconnectCause.MISSED)
  }

  private fun finishRing(ring: Ring, cause: Int) {
    dropRing(ring, cause)
    if (!ring.overCall) endService()
  }

  /** Take the ring down: its clock, its screen, its notification and its Telecom call. */
  private fun dropRing(ring: Ring, cause: Int) {
    cancelRingDeadline()
    synchronized(rings) { rings.finish(ring.callId) }
    IncomingCallActivity.ringEnded(ring.callId)
    if (ring.overCall) {
      ringNotification.cancelOverCall()
      return
    }
    telecom?.end(cause)
    telecom = null
  }

  private fun armRingDeadline(callId: String, ms: Long, why: String) {
    cancelRingDeadline()
    val deadline = Runnable { stopRing(callId, why) }
    ringDeadline = deadline
    handler.postDelayed(deadline, ms)
  }

  private fun cancelRingDeadline() {
    ringDeadline?.let { handler.removeCallbacks(it) }
    ringDeadline = null
  }

  /**
   * Tell JS what the user did with the ring. With no JS running, an answer waits
   * for the app the answer opens to ask for it, and a decline is sent by a short
   * background task ([CallDeclineTaskService]), so the host still hears it.
   */
  private fun tellJs(what: String, ring: Ring) {
    val listener = ringListener
    if (listener != null) {
      listener.invoke(what, ring)
      return
    }
    if (what == "decline") {
      try {
        startService(CallDeclineTaskService.intent(this, ring.callId))
      } catch (e: Throwable) {
        PatchLog.e(TAG, "could not send the decline for ${ring.callId}: ${e.message}", e)
      }
    }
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
    val call = telecomCall()
    telecom = call
    call.start(name, Uri.parse(CallNotificationText.chatLink(state.chat)))
    return call
  }

  private fun telecomCall(): TelecomCall =
      TelecomCall(
        this,
        onEvent = { event ->
          val ringing = synchronized(rings) { rings.current?.takeIf { !it.overCall } }
          val listener = actionListener
          when {
            // What Android does to a ringing call: a headset or car answered it, or rejected it.
            ringing != null && !ringing.answered && event == "answer" -> {
              answerRing(ringing.callId)
              IncomingCallActivity.openCall(this, ringing)
            }
            ringing != null && !ringing.answered && event == "hangup" -> declineRing(ringing.callId)
            ringing != null && !ringing.answered -> Unit
            // A hang-up from a headset's button, a car or a watch pauses the call, as Pause does.
            listener != null -> listener.invoke(if (event == "hangup") "pause" else event)
            // With no JS alive there is no call to pause: a hang-up from outside ends it.
            event == "hangup" -> endService()
          }
        },
        onError = { message ->
          actionListener?.invoke("telecom_failed")
          PatchLog.e("PatchVoiceAudio", message)
        },
      )

  private fun endTelecomCall() {
    telecom?.end()
    telecom = null
  }
}
