package dev.patchhq.app

import android.content.Context
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.telecom.DisconnectCause
import android.util.Log
import androidx.annotation.RequiresApi
import androidx.core.telecom.CallAttributesCompat
import androidx.core.telecom.CallControlResult
import androidx.core.telecom.CallControlScope
import androidx.core.telecom.CallEndpointCompat
import androidx.core.telecom.CallsManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.launch

/**
 * The call as Android knows calls (spec/07 § The call is a phone call): one
 * Core-Telecom VoIP call per Patch call, held by [VoiceAudioService].
 *
 * Registering the call is what makes Android do the call's audio the way it
 * does every other calling app's: the audio mode, focus (other audio pauses
 * for the call and resumes after it), the route to a Bluetooth or wired
 * headset and back, and telling a Bluetooth headset that a call began and
 * ended — which is what lets multipoint earbuds hand their microphone back to
 * another device afterwards. Patch sets none of that itself on Android 8+.
 *
 * The one route choice Patch makes: with no headset, the call plays on the
 * speaker (the phone is in the user's hand looking at the call bar, not at
 * their ear). A headset, when present, is Android's own choice and is left.
 * The call starts on that endpoint (the starting-endpoint API), so it never
 * begins on the earpiece, and [onEvent] says "route_settled" once the call's
 * current endpoint is the speaker or a headset: the connecting sound waits
 * for it, so it is heard where the user is listening.
 *
 * What the system does to the call comes back as [onEvent]: "stop" (hung up
 * from a car, a headset or the system), "hold" (another call took over) and
 * "unhold", and "mute" when the system's mute (a headset button) disagrees
 * with the call's.
 *
 * Switching between calls works the way calling apps do it: while another
 * call rings this one carries on; answering it puts this one on hold; and when
 * that call ends this one comes back by itself. Android does not take a held
 * VoIP call off hold for the app, so while the system holds this call it
 * watches the audio mode and, once no call has held the audio for a moment,
 * asks for "unhold" itself. A call the user paused is never resumed this way.
 *
 * NO FALLBACK: a call Android refuses to register, or a request it refuses, is
 * logged as an error and reported through [onError]; the call is not quietly
 * run outside Telecom instead.
 */
@RequiresApi(Build.VERSION_CODES.O)
class TelecomCall(
  private val context: Context,
  private val onEvent: (String) -> Unit,
  private val onError: (String) -> Unit,
) {
  companion object {
    const val TAG = "PatchTelecom"
  }

  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
  private var control: CallControlScope? = null
  /** What the call should be doing; applied when the control scope arrives too. */
  private var wantActive = true
  /** Whether Telecom has the call on hold; resume only asks Telecom when it does. */
  private var onHold = false
  private var ended = false
  /** Whether the call's route has reached the speaker or a headset (reported once). */
  private var settled = false
  /** The call's mute as the app has it, to tell a system mute from an echo of ours. */
  @Volatile var muted: Boolean = false
  /** Watching for the call that took over to end, while the system holds this one. */
  private var heldBySystem: Job? = null

  /** Register and start the call: it goes active at once (an outgoing call the user placed or answered). */
  fun start(displayName: String, address: Uri) {
    val manager = CallsManager(context)
    scope.launch {
      try {
        manager.registerAppWithTelecom(CallsManager.CAPABILITY_BASELINE)
        val starting = startingEndpoint(manager)
        Log.i(TAG, "starting on ${starting?.let { describe(it) } ?: "Android's choice (a headset)"}")
        val attributes =
          CallAttributesCompat(
            displayName = displayName,
            address = address,
            direction = CallAttributesCompat.DIRECTION_OUTGOING,
            callType = CallAttributesCompat.CALL_TYPE_AUDIO_CALL,
            callCapabilities = CallAttributesCompat.SUPPORTS_SET_INACTIVE,
            preferredStartingCallEndpoint = starting,
          )
        manager.addCall(
          attributes,
          onAnswer = { _ -> },
          onDisconnect = { cause ->
            Log.i(TAG, "system disconnected the call: $cause")
            control = null
            if (!ended) {
              ended = true
              onEvent("stop")
            }
          },
          onSetActive = {
            Log.i(TAG, "system made the call active")
            stopWatchingHold()
            wantActive = true
            onHold = false
            onEvent("unhold")
          },
          onSetInactive = {
            Log.i(TAG, "system put the call on hold")
            wantActive = false
            onHold = true
            onEvent("hold")
            watchHold()
          },
        ) {
          control = this
          Log.i(TAG, "call registered with Telecom")
          launch { apply(if (wantActive) "setActive" else "setInactive") }
          launch {
            availableEndpoints.collect { endpoints ->
              Log.i(TAG, "endpoints: ${endpoints.joinToString { describe(it) }}")
              speakerWhenNoHeadset(endpoints)
            }
          }
          launch {
            currentCallEndpoint.collect {
              Log.i(TAG, "route: ${describe(it)}")
              if (it.type != CallEndpointCompat.TYPE_EARPIECE && !settled) {
                settled = true
                onEvent("route_settled")
              }
            }
          }
          launch {
            var last: Boolean? = null
            isMuted.collect { systemMuted ->
              val changed = last != null && last != systemMuted
              last = systemMuted
              // Only a change the system made counts; its first report is just where it starts.
              if (changed && systemMuted != muted) {
                Log.i(TAG, "system mute is $systemMuted, the call's is $muted")
                onEvent("mute")
              }
            }
          }
        }
      } catch (e: kotlinx.coroutines.CancellationException) {
        throw e
      } catch (e: Throwable) {
        Log.e(TAG, "Android would not take the call: ${e.message}", e)
        onError("Android would not take the call: ${e.message}")
      }
    }
  }

  /** Hold the call (Patch paused it): Android gives the audio back to everything else. */
  fun hold() {
    if (heldBySystem != null) return // already held, and coming back when the other call ends
    wantActive = false
    onHold = true
    scope.launch { apply("setInactive") }
  }

  /** Take the call off hold (Patch resumed it). */
  fun resume() {
    stopWatchingHold()
    wantActive = true
    // The service calls this on every update; only a held call needs Telecom asked.
    if (!onHold) return
    onHold = false
    scope.launch { apply("setActive") }
  }

  /** Hang up and let go of everything; the call's route and focus go with it. */
  fun end() {
    stopWatchingHold()
    if (ended) {
      scope.cancel()
      return
    }
    ended = true
    val c = control
    control = null
    scope.launch {
      try {
        if (c != null) {
          val r = c.disconnect(DisconnectCause(DisconnectCause.LOCAL))
          if (r is CallControlResult.Error) Log.e(TAG, "disconnect refused: ${r.errorCode}")
          else Log.i(TAG, "call disconnected")
        }
      } finally {
        scope.cancel()
      }
    }
  }

  /**
   * The other call has ended once the audio mode has been back to normal for
   * two checks running: no call (ours is held) holds the audio any more.
   */
  private fun watchHold() {
    if (heldBySystem != null) return
    val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    heldBySystem =
      scope.launch {
        var normal = 0
        while (isActive) {
          delay(1_000)
          normal = if (audio.mode == AudioManager.MODE_NORMAL) normal + 1 else 0
          if (normal >= 2) {
            Log.i(TAG, "the other call has ended; taking the call off hold")
            heldBySystem = null
            onEvent("unhold")
            return@launch
          }
        }
      }
  }

  private fun stopWatchingHold() {
    heldBySystem?.cancel()
    heldBySystem = null
  }

  private suspend fun apply(what: String) {
    val c = control ?: return
    val r = if (what == "setActive") c.setActive() else c.setInactive()
    if (r is CallControlResult.Error) {
      Log.e(TAG, "$what refused: ${r.errorCode}")
      onError("Android refused to ${if (what == "setActive") "resume" else "hold"} the call (${r.errorCode})")
    } else {
      Log.i(TAG, "$what done")
    }
  }

  /**
   * Where the call starts: null (Android's choice) when a headset is there,
   * otherwise the speaker. Never the earpiece. A call with no speaker to start
   * on is an error, not a call on the earpiece.
   */
  private suspend fun startingEndpoint(manager: CallsManager): CallEndpointCompat? {
    val endpoints =
      try {
        withTimeout(3_000) { manager.getAvailableStartingCallEndpoints().first { it.isNotEmpty() } }
      } catch (e: TimeoutCancellationException) {
        throw IllegalStateException("Android listed no audio endpoints to start the call on")
      }
    if (endpoints.any { isHeadset(it) }) return null
    return endpoints.firstOrNull { it.type == CallEndpointCompat.TYPE_SPEAKER }
      ?: throw IllegalStateException("no speaker to start the call on")
  }

  private fun isHeadset(e: CallEndpointCompat) =
    e.type == CallEndpointCompat.TYPE_BLUETOOTH || e.type == CallEndpointCompat.TYPE_WIRED_HEADSET

  private suspend fun CallControlScope.speakerWhenNoHeadset(endpoints: List<CallEndpointCompat>) {
    if (endpoints.any { isHeadset(it) }) return
    val speaker = endpoints.firstOrNull { it.type == CallEndpointCompat.TYPE_SPEAKER } ?: return
    val r = requestEndpointChange(speaker)
    if (r is CallControlResult.Error) Log.e(TAG, "speaker refused: ${r.errorCode}")
  }

  private fun describe(e: CallEndpointCompat): String = "${e.name}(${e.type})"
}
