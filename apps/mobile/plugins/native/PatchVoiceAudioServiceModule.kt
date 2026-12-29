package dev.patchhq.app

import android.content.Intent
import android.os.Handler
import android.os.HandlerThread
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.bridge.WritableMap
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.modules.core.DeviceEventManagerModule

/**
 * JS-facing native module (`NativeModules.PatchVoiceAudioService`) that
 * starts / updates / stops the {@link VoiceAudioService} foreground service,
 * and forwards the notification's own button presses back to JS as
 * `PatchVoiceAudioAction` events ("mute" / "mode" / "stop" / "resume", and what
 * Android does to the call), and reports the call's audio outputs as
 * `PatchVoiceOutputs` events ([CallAudio]).
 *
 * It also drives the call held by the service (src/lib/callTransport.ts): open
 * an attempt's [CallTransport], send it a control frame, flush its playback,
 * close it — and reports what happens on it as `PatchVoiceCall` events. And it
 * is the call's clock: timers kept on a native thread and fired as
 * `PatchVoiceTimer` events, because React Native stops JS timers while the app
 * is in the background, and the call's line (heartbeat watchdog, redial) has
 * to keep time with the phone locked.
 *
 * Consumed by src/lib/voiceAudioService.ts and src/lib/callTransport.ts. NO
 * FALLBACK: errors reject the returned Promise so the JS caller surfaces them
 * rather than continuing without a live foreground service or call.
 */
class PatchVoiceAudioServiceModule(private val ctx: ReactApplicationContext) :
  ReactContextBaseJavaModule(ctx) {

  override fun getName(): String = "PatchVoiceAudioService"

  /**
   * Stop the voice service, and with it the call notification. Never creates
   * the service (a start intent from the background would), so it is safe when
   * nothing is up.
   *
   * A call lives in the JS context that started it. When that context is gone
   * (an update reloaded the app, the screen was swiped away) the call is gone
   * with it, whatever the service still shows; a context just starting has no
   * call. Either way a service still up is a call notification over nothing.
   */
  private fun stopService() {
    releaseJsAwake()
    ctx.stopService(Intent(ctx, VoiceAudioService::class.java))
  }

  /**
   * The headless task that keeps JS timers running for the call's life. React
   * Native fires no JS timer while the app is in the background unless a
   * headless task is active, and a call's JS (the socket that brings the reply,
   * its reconnect and heartbeat, a direct call's engines) runs on timers: with
   * the phone locked, a reply sat unread for 8 to 80 seconds. Null when none.
   */
  private var jsAwakeTask: Int? = null

  private fun holdJsAwake() {
    UiThreadUtil.runOnUiThread {
      if (jsAwakeTask != null) return@runOnUiThread
      val task =
        HeadlessJsTaskContext.getInstance(ctx)
          .startTask(HeadlessJsTaskConfig(CALL_AWAKE_TASK, Arguments.createMap(), 0, true))
      jsAwakeTask = task
      PatchLog.i(TAG, "call: JS kept awake (headless task $task)")
    }
  }

  private fun releaseJsAwake() {
    UiThreadUtil.runOnUiThread {
      val task = jsAwakeTask ?: return@runOnUiThread
      jsAwakeTask = null
      HeadlessJsTaskContext.getInstance(ctx).finishTask(task)
      PatchLog.i(TAG, "call: JS no longer kept awake (headless task $task)")
    }
  }

  /** A ring is up (or answered, waiting for this JS to start its call): the service is its, not a stale call's. */
  private fun ringUp(): Boolean = VoiceAudioService.rings.current?.let { !it.overCall } == true

  override fun initialize() {
    super.initialize()
    if (ringUp()) PatchLog.i(TAG, "JS started while a ring is up; the ring keeps the service")
    else stopService()
    VoiceAudioService.ringListener = { what, ring -> emit("PatchIncomingCall", ringMap(what, ring)) }
    VoiceAudioService.actionListener = { action ->
      if (ctx.hasActiveReactInstance()) {
        ctx
          .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit("PatchVoiceAudioAction", action)
      }
    }
    CallAudio.listener = { emit("PatchVoiceOutputs", outputsMap(it)) }
  }

  override fun invalidate() {
    VoiceAudioService.actionListener = null
    VoiceAudioService.ringListener = null
    CallAudio.listener = null
    VoiceAudioService.closeCall()
    if (!ringUp()) stopService()
    clockThread.quitSafely()
    super.invalidate()
  }

  private fun emit(event: String, payload: Any) {
    if (!ctx.hasActiveReactInstance()) return
    ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit(event, payload)
  }

  private fun ringMap(what: String, r: Ring): WritableMap =
    Arguments.createMap().apply {
      putString("action", what)
      putString("callId", r.callId)
      putString("chatId", r.chatId)
      putString("title", r.title)
      if (r.reason != null) putString("reason", r.reason)
    }

  /**
   * Ring for an agent's call (spec/15 § Incoming call): `callId`, `chatId`,
   * `title` (the chat's name) and `reason`. Resolves false when this call has
   * rung already, another ring is up, or a live call is on this phone.
   */
  @ReactMethod
  fun ring(call: ReadableMap, promise: Promise) {
    try {
      val callId = call.getString("callId") ?: throw IllegalArgumentException("a ring needs its callId")
      val chatId = call.getString("chatId") ?: throw IllegalArgumentException("a ring needs its chatId")
      val rang =
        VoiceAudioService.ring(
          ctx,
          Ring(
            callId = callId,
            chatId = chatId,
            title = call.getString("title") ?: ctx.getString(ctx.applicationInfo.labelRes),
            reason = if (call.hasKey("reason")) call.getString("reason") else null,
          ),
        )
      promise.resolve(rang)
    } catch (e: Throwable) {
      promise.reject("ring_failed", e.message, e)
    }
  }

  /** The host says this ring is over (answered elsewhere, declined, rung out): stop it here. */
  @ReactMethod
  fun endRing(callId: String, promise: Promise) {
    try {
      VoiceAudioService.endRing(ctx, callId)
      promise.resolve(null)
    } catch (e: Throwable) {
      promise.reject("ring_end_failed", e.message, e)
    }
  }

  /** Ring for a timer until it is stopped (spec/16 § Timers and alarms). */
  @ReactMethod
  fun ringTimer(timerId: String, title: String, body: String, promise: Promise) {
    try {
      TimerRingNotification(ctx).show(timerId, title, body)
      promise.resolve(null)
    } catch (e: Throwable) {
      promise.reject("timer_ring_failed", e.message, e)
    }
  }

  /** The timer is not ringing any more: take its ring down. */
  @ReactMethod
  fun endTimerRing(timerId: String, promise: Promise) {
    TimerRingNotification(ctx).end(timerId)
    promise.resolve(null)
  }

  /** A ring answered before this JS was listening: the call JS is to start now, or null. */
  @ReactMethod
  fun answeredRing(promise: Promise) {
    val r = VoiceAudioService.rings.current?.takeIf { it.answered && !it.overCall }
    promise.resolve(r?.let { ringMap("answer", it) })
  }

  /** Whether Android lets Patch ring full screen (Android 14+ asks the user; below, always). */
  @ReactMethod
  fun canRingFullScreen(promise: Promise) {
    promise.resolve(RingNotification(ctx).canRingFullScreen())
  }

  /** Open Android's page where the user lets Patch ring full screen. */
  @ReactMethod
  fun openFullScreenSettings(promise: Promise) {
    try {
      val intent =
        if (android.os.Build.VERSION.SDK_INT >= 34) {
          Intent(
            android.provider.Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT,
            android.net.Uri.parse("package:${ctx.packageName}"),
          )
        } else {
          Intent(
            android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            android.net.Uri.parse("package:${ctx.packageName}"),
          )
        }
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      ctx.startActivity(intent)
      promise.resolve(null)
    } catch (e: Throwable) {
      promise.reject("settings_failed", e.message, e)
    }
  }

  private fun outputsMap(s: CallAudio.Snapshot): WritableMap {
    val map = Arguments.createMap()
    map.putString("current", s.current)
    map.putBoolean("watching", s.watching)
    val outputs = Arguments.createArray()
    for (o in s.outputs) {
      outputs.pushMap(
        Arguments.createMap().apply {
          putString("id", o.id)
          putString("name", o.name)
          putString("kind", o.kind)
        }
      )
    }
    map.putArray("outputs", outputs)
    return map
  }

  private fun callEvent(kind: String, id: Int, fill: WritableMap.() -> Unit = {}) {
    val map = Arguments.createMap()
    map.putString("kind", kind)
    map.putInt("id", id)
    map.fill()
    emit("PatchVoiceCall", map)
  }

  private val callEvents =
    object : CallTransport.Events {
      override fun onOpen(id: Int) = callEvent("open", id)

      override fun onFrame(id: Int, text: String) = callEvent("frame", id) { putString("text", text) }

      override fun onReplyAudio(id: Int, bytes: Int) =
        callEvent("reply_audio", id) { putInt("bytes", bytes) }

      override fun onClosed(id: Int, code: Int, reason: String, error: String?) {
        if (VoiceAudioService.call?.id == id) VoiceAudioService.call = null
        callEvent("closed", id) {
          putInt("code", code)
          putString("reason", reason)
          if (error != null) putString("error", error)
        }
      }

      override fun onMicError(id: Int, message: String) =
        callEvent("mic_error", id) { putString("message", message) }

      override fun onAudioStopped(id: Int, reason: String, detail: String) =
        callEvent("audio_stopped", id) {
          putString("reason", reason)
          putString("detail", detail)
        }
    }

  /**
   * Open attempt `id` of the call: dial `url`, send `startFrame` once it is
   * open, then stream the microphone. Closes any attempt still open.
   */
  @ReactMethod
  fun callOpen(id: Int, url: String, startFrame: String, promise: Promise) {
    try {
      VoiceAudioService.closeCall()
      val call = CallTransport(ctx.applicationContext, id, url, startFrame, callEvents)
      call.open()
      VoiceAudioService.call = call
      promise.resolve(null)
    } catch (e: Throwable) {
      promise.reject("call_open_failed", e.message, e)
    }
  }

  /** Send a control frame on attempt `id`; resolves false when that attempt has no open socket. */
  @ReactMethod
  fun callSend(id: Int, text: String, promise: Promise) {
    val call = VoiceAudioService.call
    promise.resolve(call != null && call.id == id && call.send(text))
  }

  /** Close attempt `id`, if it is the open one. */
  @ReactMethod
  fun callClose(id: Int, promise: Promise) {
    if (VoiceAudioService.call?.id == id) VoiceAudioService.closeCall()
    promise.resolve(null)
  }

  /** Drop the reply audio queued and playing on the open attempt. */
  @ReactMethod
  fun callFlush(promise: Promise) {
    VoiceAudioService.call?.flushPlayback()
    promise.resolve(null)
  }

  private val clockThread = HandlerThread("patch-voice-clock").apply { start() }
  private val clock = Handler(clockThread.looper)
  private val timers = HashMap<Int, Runnable>()

  /** Fire `PatchVoiceTimer` with `id` after `ms`, on a native thread. */
  @ReactMethod
  fun setTimer(id: Int, ms: Double) {
    val fire = Runnable {
      synchronized(timers) { timers.remove(id) }
      emit("PatchVoiceTimer", id)
    }
    synchronized(timers) { timers.put(id, fire) }?.let { clock.removeCallbacks(it) }
    clock.postDelayed(fire, ms.toLong())
  }

  @ReactMethod
  fun clearTimer(id: Int) {
    synchronized(timers) { timers.remove(id) }?.let { clock.removeCallbacks(it) }
  }

  /** Required by NativeEventEmitter; the emitting is done above. */
  @ReactMethod fun addListener(eventName: String) = Unit

  @ReactMethod fun removeListeners(count: Int) = Unit

  private fun send(action: String, state: ReadableMap, firstStart: Boolean) {
    val intent =
      Intent(ctx, VoiceAudioService::class.java).apply {
        this.action = action
        putExtra(VoiceAudioService.EXTRA_FIRST_START, firstStart)
        putExtra(VoiceAudioService.EXTRA_CHAT, state.getString("chatId"))
        putExtra(VoiceAudioService.EXTRA_TITLE, state.getString("title"))
        putExtra(VoiceAudioService.EXTRA_STARTED_AT, state.getDouble("startedAt").toLong())
        putExtra(VoiceAudioService.EXTRA_MODE, state.getString("mode") ?: "call")
        putExtra(VoiceAudioService.EXTRA_MUTED, state.getBoolean("muted"))
        putExtra(VoiceAudioService.EXTRA_PAUSED, state.getBoolean("paused"))
        putExtra(VoiceAudioService.EXTRA_COST, state.getString("cost"))
        putExtra(VoiceAudioService.EXTRA_LINE, state.getString("line"))
      }
    // Only the first start promotes the service to the foreground. An update goes
    // to a service that is already foreground — which makes this app count as in
    // the foreground for startService — so headphones going back in can resume a
    // paused call from the background, where startForegroundService is refused.
    if (firstStart) {
      ctx.startForegroundService(intent)
    } else {
      ctx.startService(intent)
    }
  }

  /**
   * Start the service for a call. `state` is the session as the notification
   * shows it: the chat (`chatId`, and its `title` as the caller), when the call
   * began (`startedAt`), `mode`, `muted`, `paused`, `cost` and `line` (what the
   * line is doing when it is not simply live). Starting it registers the call
   * with Android, which then reports where the call's audio can go.
   */
  @ReactMethod
  fun start(state: ReadableMap, promise: Promise) {
    try {
      send(VoiceAudioService.ACTION_START, state, true)
      holdJsAwake()
      promise.resolve(null)
    } catch (e: Throwable) {
      promise.reject("voice_fg_start_failed", e.message, e)
    }
  }

  /**
   * Re-render the notification for a session that is already running — the
   * mode flipped, the mic was muted, the cost moved, or the call paused or
   * resumed. Same START path: the service is already foreground, so this only
   * rebuilds the notification and, on a pause or resume, holds or resumes the
   * call with Android.
   */
  @ReactMethod
  fun update(state: ReadableMap, promise: Promise) {
    try {
      send(VoiceAudioService.ACTION_START, state, false)
      promise.resolve(null)
    } catch (e: Throwable) {
      promise.reject("voice_fg_update_failed", e.message, e)
    }
  }

  /**
   * Move the call to the output `id` (one of those reported). Settles when Android has answered the
   * request: resolved once it has moved the call, rejected if it refused. The new current output
   * comes back as an event.
   */
  @ReactMethod
  fun selectOutput(id: String, promise: Promise) {
    val call = VoiceAudioService.telecom
    if (call == null) {
      promise.reject("no_call", "there is no call to move")
      return
    }
    call.selectEndpoint(id) { refusal ->
      if (refusal == null) promise.resolve(null) else promise.reject("output_refused", refusal)
    }
  }

  @ReactMethod
  fun stop(promise: Promise) {
    try {
      stopService()
      promise.resolve(null)
    } catch (e: Throwable) {
      promise.reject("voice_fg_stop_failed", e.message, e)
    }
  }

  companion object {
    private const val TAG = "PatchVoiceAudio"
    /** Registered in index.ts; its promise never settles, so only [releaseJsAwake] ends it. */
    const val CALL_AWAKE_TASK = "PatchCallAwake"
  }
}
