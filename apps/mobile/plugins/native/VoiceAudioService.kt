package dev.patchhq.app

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Person
import android.app.Service
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.net.Uri
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager

/**
 * Foreground service that keeps the voice session (mic + audio focus) alive
 * while the app is backgrounded — required by Android for any app that
 * records audio off-screen (spec/15 ## Native specifics: "Foreground service
 * while voice is active (OS requires it)").
 *
 * The persistent notification is the CONTROL SURFACE for a phone the user is
 * not looking at (spec/15 § Voice tab): it names the mode and carries
 * Mute, a mode switch and End call. Those actions come back to JS
 * through {@link actionListener} so the app state and the notification never
 * disagree — a notification button that only changed the notification would be
 * a lie about what the call is doing.
 *
 * Audio focus is requested as AUDIOFOCUS_GAIN, so music and navigation prompts
 * duck for the session rather than playing over it. A call answered on its own
 * for an agent (Answer automatically in hands-free) takes
 * AUDIOFOCUS_GAIN_TRANSIENT instead: the other app pauses for it and resumes by
 * itself when the call ends and focus is abandoned. A hands-free session holds
 * the same service and the same focus: silence is not the same as being
 * finished, and a session Android drops while the phone is in a pocket is the
 * failure this prevents.
 *
 * A paused call (spec/07 § Pause) keeps the service: the voice session is
 * closed, focus and the headset route are released so other audio plays again,
 * and the notification reads Paused with Resume and End. The service stays so
 * that headphones going back in can resume the call from the background —
 * Android only lets the microphone start again under a service that is
 * already running.
 *
 * Headphones coming and going are reported to JS ("headset_removed" /
 * "headset_added"), which pauses and resumes the call.
 *
 * The call itself lives here too, on native threads: [call] is the open
 * attempt's [CallTransport] (socket, microphone, heartbeat echo, playback), so
 * the call keeps going with the screen off, the phone locked or the app in the
 * background (spec/07 § A call keeps going in the background). While a call is
 * not paused the service holds a partial wake lock, so the CPU keeps the
 * socket answered and the call's clock (PatchVoiceAudioServiceModule's timers)
 * running when the screen is off.
 *
 * Started/stopped from JS via PatchVoiceAudioServiceModule. NO FALLBACK: if
 * the platform refuses to promote us to foreground we throw, surfacing the
 * failure rather than silently dropping background audio.
 */
class VoiceAudioService : Service() {
  companion object {
    const val CHANNEL_ID = "patch_voice_call"
    /** The channel before the call notification: low importance, so no heads-up and no call chip. */
    private const val OLD_CHANNEL_ID = "patch_voice_fg"
    private const val QUIET_GROUP = "patch_voice_call_quiet"
    const val NOTIFICATION_ID = 4711
    const val EXTRA_CHAT = "chat"
    const val EXTRA_TITLE = "title"
    const val EXTRA_STARTED_AT = "startedAt"
    const val EXTRA_MODE = "mode"
    const val EXTRA_MUTED = "muted"
    const val EXTRA_PAUSED = "paused"
    const val EXTRA_COST = "cost"
    const val EXTRA_LINE = "line"
    const val EXTRA_TRANSIENT_FOCUS = "transientFocus"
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
    const val ACTION_SPEAKER = "dev.patchhq.app.voice.SPEAKER"
    const val EXTRA_SPEAKER_ON = "speakerOn"

    /**
     * Set by PatchVoiceAudioServiceModule while the React context is alive.
     * The service calls it with the bare action name when the user presses one
     * of the notification's buttons; JS owns what that means.
     */
    @Volatile var actionListener: ((String) -> Unit)? = null

    /**
     * Where the call's audio is, as Android reports it: "earpiece", "speaker"
     * or "headset"; null until Android has said (and after the call). Kept so
     * JS, which subscribes after the service is up, can ask rather than race
     * the event, and so the call's sounds know whether to pin themselves to
     * the earpiece until it is known.
     */
    @Volatile var route: String? = null

    /** The call is muted: the transport stops sending microphone frames. Set from every start and update. */
    @Volatile var muted: Boolean = false

    /** The open attempt of a voice agent call, while one is open. */
    @Volatile var call: CallTransport? = null

    /** Close the open attempt, if any. */
    fun closeCall() {
      val c = call
      call = null
      c?.close()
    }
  }

  private var wakeLock: PowerManager.WakeLock? = null

  private var focusRequest: AudioFocusRequest? = null
  private var previousMode: Int? = null
  private var scoStarted = false
  private var deviceCallbackRegistered = false
  private var chat: String? = null
  /** The chat's title: the caller the notification names. */
  private var title: String? = null
  /** When the call began, epoch ms: the notification's running timer counts from here. */
  private var startedAt: Long = 0
  private var mode: String = "call"
  private var muted: Boolean = false
  private var paused: Boolean = false
  /** What the call has cost so far, as the app formats it; null until the host has said. */
  private var cost: String? = null
  /** What the line is doing when it is not simply live ("Connecting…", "Lost contact"); null when it is. */
  private var line: String? = null
  private var transientFocus: Boolean = false
  private var inForeground = false
  /** The call as Android knows it (Android 8+), which owns the call's audio there. */
  private var telecom: TelecomCall? = null

  /** Android 8+: the call is a Telecom call and Android does its audio; below, this service does. */
  private val usesTelecom = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O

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
      ACTION_SPEAKER -> {
        setSpeaker(intent.getBooleanExtra(EXTRA_SPEAKER_ON, false))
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
    chat = intent.getStringExtra(EXTRA_CHAT)
    title = intent.getStringExtra(EXTRA_TITLE)
    startedAt = intent.getLongExtra(EXTRA_STARTED_AT, 0)
    mode = intent.getStringExtra(EXTRA_MODE) ?: "call"
    muted = intent.getBooleanExtra(EXTRA_MUTED, false)
    Companion.muted = muted
    paused = intent.getBooleanExtra(EXTRA_PAUSED, false)
    cost = intent.getStringExtra(EXTRA_COST)
    line = intent.getStringExtra(EXTRA_LINE)
    transientFocus = intent.getBooleanExtra(EXTRA_TRANSIENT_FOCUS, false)
    ensureChannel()
    watchHeadsetChanges()
    if (usesTelecom) {
      val call = telecom ?: startTelecomCall()
      call.muted = muted
      if (paused) call.hold() else call.resume()
    }
    if (!usesTelecom && route == null) {
      // Below Android 8 this service routes the call itself, at once.
      reportRoute(if (headsetConnected()) "headset" else "earpiece")
    }
    if (paused) {
      // Nothing is listening or speaking: give the audio back to everything else.
      releaseHeadsetRoute()
      abandonAudioFocus()
      releaseWakeLock()
    } else {
      requestAudioFocus()
      routeToHeadset()
      acquireWakeLock()
    }
    if (!inForeground) {
      startForeground(NOTIFICATION_ID, buildNotification())
      inForeground = true
    } else {
      // Already foreground: redraw the notification only. Promoting again would
      // re-check the microphone type, which Android refuses from the background —
      // and headphones going back in resumes a paused call from exactly there.
      val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      mgr.notify(NOTIFICATION_ID, buildNotification())
    }
    return START_NOT_STICKY
  }

  /** Every way the call ends comes here: the notification goes with the service. */
  private fun endService() {
    endTelecomCall()
    closeCall()
    releaseWakeLock()
    stopWatchingHeadsets()
    releaseHeadsetRoute()
    abandonAudioFocus()
    stopForegroundCompat()
    stopSelf()
  }

  override fun onDestroy() {
    endTelecomCall()
    closeCall()
    releaseWakeLock()
    stopWatchingHeadsets()
    releaseHeadsetRoute()
    abandonAudioFocus()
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

  @androidx.annotation.RequiresApi(Build.VERSION_CODES.O)
  private fun startTelecomCall(): TelecomCall {
    val name = title ?: getString(applicationInfo.labelRes)
    val call =
      TelecomCall(
        this,
        onEvent = { event ->
          if (event.startsWith("route:")) {
            reportRoute(event.removePrefix("route:"))
            return@TelecomCall
          }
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
    route = null
    telecom = call
    call.start(name, Uri.parse(CallNotificationText.chatLink(chat)))
    return call
  }

  private fun endTelecomCall() {
    telecom?.end()
    telecom = null
    route = null
  }

  private fun requestAudioFocus() {
    if (usesTelecom || focusRequest != null) return
    val manager = getSystemService(Context.AUDIO_SERVICE) as AudioManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val attributes =
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
          .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
          .build()
      val request =
        AudioFocusRequest.Builder(focusGain())
          .setAudioAttributes(attributes)
          .setWillPauseWhenDucked(false)
          .build()
      focusRequest = request
      manager.requestAudioFocus(request)
    } else {
      @Suppress("DEPRECATION")
      manager.requestAudioFocus(
        null,
        AudioManager.STREAM_VOICE_CALL,
        focusGain(),
      )
    }
  }

  // Transient for a call answered on its own for an agent: the app it paused
  // resumes when focus is abandoned at the end of the call.
  private fun focusGain(): Int =
    if (transientFocus) AudioManager.AUDIOFOCUS_GAIN_TRANSIENT else AudioManager.AUDIOFOCUS_GAIN

  /** The call's route as Android has it: kept, told to the call's sounds, and told to JS. */
  private fun reportRoute(kind: String) {
    if (route == kind) return
    route = kind
    PatchLog.i("PatchVoiceAudio", "call route is $kind")
    PatchCallSoundsModule.followCallRoute()
    actionListener?.invoke("route:$kind")
  }

  private fun headsetConnected(): Boolean {
    val manager = getSystemService(Context.AUDIO_SERVICE) as AudioManager
    return manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any { it.type in headsetTypes }
  }

  /** The speakerphone button. On 8+ Core-Telecom moves the call; below, this service does. */
  private fun setSpeaker(on: Boolean) {
    if (usesTelecom) {
      val call = telecom
      if (call == null) PatchLog.e("PatchVoiceAudio", "speaker asked for with no call")
      else call.setSpeaker(on)
      return
    }
    if (headsetConnected()) {
      PatchLog.e("PatchVoiceAudio", "speaker asked for while a headset is the route")
      return
    }
    val manager = getSystemService(Context.AUDIO_SERVICE) as AudioManager
    @Suppress("DEPRECATION") manager.isSpeakerphoneOn = on
    reportRoute(if (on) "speaker" else "earpiece")
  }

  // VOICE_COMMUNICATION audio follows the call route, which only reaches a
  // wired or Bluetooth headset once Android is in communication mode and that
  // device is chosen. Without this the reply plays from the phone speaker.
  private fun routeToHeadset() {
    if (usesTelecom || paused) return
    val manager = getSystemService(Context.AUDIO_SERVICE) as AudioManager
    // Never remember a communication mode as the one to go back to: if something
    // else had already put Android in one, restoring it would leave the
    // headset's call mic open after the session.
    if (previousMode == null) previousMode = normalModeOrNormal(manager.mode)
    manager.mode = AudioManager.MODE_IN_COMMUNICATION
    val headset = headsetTypes
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      val device = manager.availableCommunicationDevices.firstOrNull { it.type in headset }
      if (device == null) {
        PatchLog.i("PatchVoiceAudio", "no headset connected; using the phone's own route")
      } else if (!manager.setCommunicationDevice(device)) {
        PatchLog.w("PatchVoiceAudio", "setCommunicationDevice refused ${device.type}")
      }
    } else {
      @Suppress("DEPRECATION")
      if (manager.isWiredHeadsetOn) {
        manager.isSpeakerphoneOn = false
      } else if (manager.isBluetoothScoAvailableOffCall) {
        manager.startBluetoothSco()
        scoStarted = true
      } else {
        manager.isSpeakerphoneOn = false
      }
    }
  }

  // Headphones out pauses the call and back in resumes it (spec/07 § Pause):
  // JS owns that decision and is told of each change. A headset connected while
  // the call is live also takes the call onto it now, since the route is
  // otherwise chosen once at start. A headset removed is not rerouted to the
  // phone's speaker: the call is pausing, and the reply must not play out loud
  // in the meantime. With no JS to tell (the React context gone), the call is
  // moved to the phone's own route rather than left on a device that is gone.
  private val deviceCallback =
    object : AudioDeviceCallback() {
      override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>) {
        if (removed.any { it.type in headsetTypes }) {
          val listener = actionListener
          if (listener != null) {
            PatchLog.i("PatchVoiceAudio", "headset removed (paused=$paused); telling JS")
            listener.invoke("headset_removed")
          } else if (!paused) {
            PatchLog.w("PatchVoiceAudio", "headset removed with no JS listening; moving to the phone's route")
            rerouteAfterDeviceChange()
          }
        }
      }

      override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>) {
        if (added.any { it.type in headsetTypes }) {
          PatchLog.i("PatchVoiceAudio", "headset connected (paused=$paused)")
          if (!paused) rerouteAfterDeviceChange()
          actionListener?.invoke("headset_added")
        }
      }
    }

  private fun watchHeadsetChanges() {
    if (deviceCallbackRegistered) return
    val manager = getSystemService(Context.AUDIO_SERVICE) as AudioManager
    manager.registerAudioDeviceCallback(deviceCallback, Handler(Looper.getMainLooper()))
    deviceCallbackRegistered = true
  }

  private fun rerouteAfterDeviceChange() {
    if (usesTelecom) return
    val manager = getSystemService(Context.AUDIO_SERVICE) as AudioManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      manager.clearCommunicationDevice()
    } else if (scoStarted) {
      @Suppress("DEPRECATION") manager.stopBluetoothSco()
      scoStarted = false
    }
    routeToHeadset()
  }

  private fun stopWatchingHeadsets() {
    if (!deviceCallbackRegistered) return
    val manager = getSystemService(Context.AUDIO_SERVICE) as AudioManager
    manager.unregisterAudioDeviceCallback(deviceCallback)
    deviceCallbackRegistered = false
  }

  private fun normalModeOrNormal(mode: Int): Int =
    if (mode == AudioManager.MODE_IN_COMMUNICATION || mode == AudioManager.MODE_IN_CALL) {
      AudioManager.MODE_NORMAL
    } else {
      mode
    }

  // Hand the headset's call mic back: clear the chosen device, stop SCO whether
  // or not this service started it (on Android 12+ the platform opens it for
  // us), and leave communication mode. Whatever the platform still reports
  // afterwards is logged, so a link that stays open is seen rather than silent.
  private fun releaseHeadsetRoute() {
    if (usesTelecom) return
    val manager = getSystemService(Context.AUDIO_SERVICE) as AudioManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      manager.clearCommunicationDevice()
    }
    @Suppress("DEPRECATION") manager.stopBluetoothSco()
    scoStarted = false
    manager.mode = normalModeOrNormal(previousMode ?: AudioManager.MODE_NORMAL)
    previousMode = null
    @Suppress("DEPRECATION") val scoOn = manager.isBluetoothScoOn
    if (scoOn || manager.mode != AudioManager.MODE_NORMAL) {
      PatchLog.w("PatchVoiceAudio", "headset route released but sco=$scoOn mode=${manager.mode}")
    }
  }

  private val headsetTypes =
    setOf(
      AudioDeviceInfo.TYPE_WIRED_HEADSET,
      AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
      AudioDeviceInfo.TYPE_USB_HEADSET,
      AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
      AudioDeviceInfo.TYPE_BLE_HEADSET,
    )

  private fun abandonAudioFocus() {
    if (usesTelecom) return
    val manager = getSystemService(Context.AUDIO_SERVICE) as AudioManager
    val request = focusRequest
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && request != null) {
      manager.abandonAudioFocusRequest(request)
    } else if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      @Suppress("DEPRECATION") manager.abandonAudioFocus(null)
    }
    focusRequest = null
  }

  // A call channel: high importance is what lets Android show the call chip and
  // treat this as a call, but it is made silent here — the call's own sounds
  // are played by the app, and posting must not ring or buzz.
  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    mgr.deleteNotificationChannel(OLD_CHANNEL_ID)
    if (mgr.getNotificationChannel(CHANNEL_ID) != null) return
    val channel =
      NotificationChannel(CHANNEL_ID, "Calls", NotificationManager.IMPORTANCE_HIGH).apply {
        setShowBadge(false)
        setSound(null, null)
        enableVibration(false)
      }
    mgr.createNotificationChannel(channel)
  }

  /** Whether one of the app's screens is in front of the user right now. */
  private fun appInForeground(): Boolean {
    val info = ActivityManager.RunningAppProcessInfo()
    ActivityManager.getMyMemoryState(info)
    return info.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
  }

  private fun serviceAction(action: String, requestCode: Int): PendingIntent {
    val intent = Intent(this, VoiceAudioService::class.java).apply { this.action = action }
    return PendingIntent.getService(
      this,
      requestCode,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  // The notification is the call. On Android 12+ it is the call as Android knows
  // calls (CallStyle): the chat is the caller, with the app's icon; the system
  // draws the hang-up button (its own label) and the status-bar call chip with
  // the timer, which Android shows whenever Patch itself is not on screen. Below
  // that there is no CallStyle, so the same call is an ordinary ongoing
  // notification with End as its first action. Either way it is titled with the
  // chat, and the timer, the body and the tap (opening the call in its chat) are
  // the same.
  //
  // It asks to be promoted (Android 16 Live Updates): a promoted call sits at
  // the top of the lock screen and the shade, expanded, so End is there without
  // opening it. Promotion needs a content title, which is why CallStyle gets one
  // too. Public visibility keeps the lock screen showing the call and its
  // buttons when the user hides notification content there. Older Android
  // ignores the request.
  private fun buildNotification(): Notification {
    val open =
      Intent(Intent.ACTION_VIEW, Uri.parse(CallNotificationText.chatLink(chat))).apply {
        setPackage(packageName)
        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
      }
    val contentIntent =
      PendingIntent.getActivity(
        this,
        0,
        open,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    val handsFree = mode == "hands-free"
    val name = title ?: getString(applicationInfo.labelRes)
    val callStyle = CallNotificationText.usesCallStyle(Build.VERSION.SDK_INT)
    val builder =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        Notification.Builder(this, CHANNEL_ID)
      } else {
        @Suppress("DEPRECATION") Notification.Builder(this)
      }
    builder
      .setSmallIcon(applicationInfo.icon)
      .setCategory(Notification.CATEGORY_CALL)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .setContentIntent(contentIntent)
      .setContentTitle(name)
      .setContentText(CallNotificationText.body(mode, paused, line, cost))
      .addExtras(Bundle().apply { putBoolean(CallNotificationText.EXTRA_REQUEST_PROMOTED_ONGOING, true) })
    // The call pops up over the screen only when the app is not already on it.
    // A lone child of a group that alerts by its summary never alerts, so it
    // never peeks, while the Calls channel keeps it a call (status bar chip).
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && appInForeground()) {
      builder.setGroup(QUIET_GROUP).setGroupAlertBehavior(Notification.GROUP_ALERT_SUMMARY)
    }
    if (callStyle) {
      val caller =
        Person.Builder()
          .setName(name)
          .setIcon(Icon.createWithResource(this, applicationInfo.icon))
          .setImportant(true)
          .build()
      builder.setStyle(
        Notification.CallStyle.forOngoingCall(caller, serviceAction(ACTION_END_FROM_NOTIFICATION, 1))
      )
    }
    // The timer runs while the call does; a paused call has none to show.
    if (!paused && startedAt > 0) {
      builder.setWhen(startedAt).setShowWhen(true).setUsesChronometer(true)
    }
    for (action in CallNotificationText.actions(callStyle, paused)) {
      val (label, intentAction, requestCode) =
        when (action) {
          CallNotificationText.Action.HANG_UP ->
            Triple("End", ACTION_END_FROM_NOTIFICATION, 1)
          CallNotificationText.Action.MUTE ->
            Triple(if (muted) "Unmute" else "Mute", ACTION_MUTE, 2)
          CallNotificationText.Action.MODE ->
            Triple(if (handsFree) "Take the call" else "Hands-free", ACTION_MODE, 3)
          CallNotificationText.Action.RESUME -> Triple("Resume", ACTION_RESUME, 4)
        }
      builder.addAction(
        Notification.Action.Builder(null, label, serviceAction(intentAction, requestCode)).build()
      )
    }
    return builder.build()
  }

  private fun stopForegroundCompat() {
    inForeground = false
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      stopForeground(STOP_FOREGROUND_REMOVE)
    } else {
      @Suppress("DEPRECATION") stopForeground(true)
    }
  }
}
