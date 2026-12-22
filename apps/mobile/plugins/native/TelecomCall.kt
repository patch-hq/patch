package dev.patchhq.app

import android.content.Context
import android.media.AudioManager
import android.net.Uri
import android.telecom.DisconnectCause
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
import kotlinx.coroutines.flow.first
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
 * another device afterwards. Patch sets none of that itself.
 *
 * The call starts on [CallAudio.chooseStarting] of the endpoints Android offers
 * before it exists. After that Patch makes no route choice: the outputs on offer
 * and the one in use are whatever Android reports, published to [CallAudio], and
 * [selectEndpoint] moves the call to one the user picked. A call on the phone's own outputs
 * starts on the speaker and follows [CallProximity]: the earpiece, with the screen off, while
 * the phone is at the ear, the speaker when it comes away.
 *
 * What the system does to the call comes back as [onEvent]: "hangup" (hung up
 * from a headset's button, a car or a watch: the call is let go of Telecom as a
 * paused one is, so it can resume), "hold" (another call took over) and
 * "unhold", and "mute" when the system's mute (a headset button) disagrees
 * with the call's.
 *
 * Switching between calls works the way calling apps do it: while another
 * call rings this one carries on; answering it puts this one on hold; and when
 * that call ends this one comes back by itself.
 *
 * A held Telecom call still owns the audio: Android keeps the audio mode in
 * communication (and the Bluetooth link up) for it, and never takes it off hold
 * for the app. So a paused or held call does not stay held: it is disconnected
 * from Telecom ([release]), which gives the mode, focus and route back, and
 * registered again on resume. While it is released the call watches two things
 * itself: the outputs the phone offers ([OutputWatch], so a headset arriving can
 * resume it), and, after the system held it, the audio mode, so that once no
 * call has held the audio for a moment it asks for "unhold". A call the user
 * paused is never resumed by the mode.
 *
 * NO FALLBACK: a call Android refuses to register, or a request it refuses, is
 * logged as an error and reported through [onError]; the call is not quietly
 * run outside Telecom instead.
 */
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
  /** What the call registered as, to register it again after a pause or hold. */
  private var displayName: String? = null
  private var address: Uri? = null
  /** The call is disconnected from Telecom while paused or held, and registers again on resume. */
  private var released = false
  /** Our own disconnect is under way: the system's word that the call is gone is not a hang-up. */
  private var releasing = false
  private val outputWatch = OutputWatch(context)
  /** What the call should be doing; applied when the control scope arrives too. */
  private var wantActive = true
  /** Whether Telecom has the call on hold; resume only asks Telecom when it does. */
  private var onHold = false
  private var ended = false
  /** The endpoints Android currently offers the call, for [selectEndpoint]. */
  private var endpoints: List<CallEndpointCompat> = emptyList()
  /** The call's mute as the app has it, to tell a system mute from an echo of ours. */
  @Volatile var muted: Boolean = false
  private val proximity = CallProximity(context) { near -> followProximity(near) }
  /** Watching for the call that took over to end, while the system holds this one. */
  private var heldBySystem: Job? = null

  /** The call came in and is ringing (an agent calling): it goes active only when answered. */
  private var incoming = false
  /** Answer was pressed before Telecom handed over the call's control. */
  private var answerWanted = false
  /** The ringing call has been answered, by Patch or by the system (a headset, a car). */
  @Volatile var answered = false
    private set

  /** Register and start the call: it goes active at once (an outgoing call the user placed). */
  fun start(displayName: String, address: Uri) =
    register(displayName, address, CallAttributesCompat.DIRECTION_OUTGOING)

  /**
   * Register an agent's call as ringing (spec/15 § Incoming call). It is not active
   * until [answer], or until the system answers it (a headset's or a car's answer
   * button), which comes back as the "answer" event. Answered, it is this call's
   * Telecom call from then on: the same object goes on to hold, resume and end it.
   */
  fun ring(displayName: String, address: Uri) {
    incoming = true
    wantActive = false
    register(displayName, address, CallAttributesCompat.DIRECTION_INCOMING)
  }

  /** Answer the ringing call. Before Telecom has handed over control it is answered on arrival. */
  fun answer() {
    if (!incoming || answered) return
    answerWanted = true
    scope.launch { control?.let { answerNow(it) } }
  }

  private suspend fun answerNow(c: CallControlScope) {
    if (answered) return
    val r = c.answer(CallAttributesCompat.CALL_TYPE_AUDIO_CALL)
    if (r is CallControlResult.Error) {
      PatchLog.e(TAG, "answer refused: ${r.errorCode}")
      onError("Android refused to answer the call (${r.errorCode})")
      return
    }
    answered = true
    wantActive = true
    proximity.start()
    PatchLog.i(TAG, "call answered")
  }

  private fun register(displayName: String, address: Uri, direction: Int) {
    this.displayName = displayName
    this.address = address
    val manager = CallsManager(context)
    scope.launch {
      try {
        manager.registerAppWithTelecom(CallsManager.CAPABILITY_BASELINE)
        val starting = manager.getAvailableStartingCallEndpoints().first()
        PatchLog.i(TAG, "starting endpoints: ${starting.joinToString { describe(it) }}")
        val attributes =
          CallAttributesCompat(
            displayName = displayName,
            address = address,
            direction = direction,
            callType = CallAttributesCompat.CALL_TYPE_AUDIO_CALL,
            callCapabilities = CallAttributesCompat.SUPPORTS_SET_INACTIVE,
            preferredStartingCallEndpoint = CallAudio.chooseStarting(starting, ::kindOf),
          )
        manager.addCall(
          attributes,
          // The system answered the ringing call (a headset, a car, a watch).
          onAnswer = { _ ->
            PatchLog.i(TAG, "system answered the call")
            answered = true
            wantActive = true
            proximity.start()
            onEvent("answer")
          },
          onDisconnect = { cause ->
            PatchLog.i(TAG, "system disconnected the call: $cause")
            // Our own release is not a hang-up from the system.
            if (!releasing && !released && !ended) {
              control = null
              hold()
              onEvent("hangup")
            }
          },
          onSetActive = {
            PatchLog.i(TAG, "system made the call active")
            stopWatchingHold()
            wantActive = true
            onHold = false
            onEvent("unhold")
          },
          onSetInactive = {
            PatchLog.i(TAG, "system put the call on hold")
            wantActive = false
            onHold = true
            // Held, the call would keep the audio mode in communication and never see the
            // other call end: let the audio go, and watch for it to come free.
            release()
            onEvent("hold")
            watchHold()
          },
        ) {
          control = this
          PatchLog.i(TAG, "call registered with Telecom")
          if (released) {
            // Paused while Telecom was still taking the call: it is let go as soon as it arrives.
            control = null
            releasing = true
            launch {
              try {
                disconnect(DisconnectCause(DisconnectCause.LOCAL))
              } finally {
                releasing = false
              }
            }
            return@addCall
          }
          // A ringing call stays ringing until it is answered; an outgoing one goes active now.
          if (incoming) {
            if (answerWanted) launch { answerNow(this@addCall) }
          } else {
            proximity.start()
            launch { apply(if (wantActive) "setActive" else "setInactive") }
          }
          launch {
            availableEndpoints.collect { offered ->
              PatchLog.i(TAG, "endpoints: ${offered.joinToString { describe(it) }}")
              // Telecom reports a last set as the call tears down; it is not the next call's.
              if (ended || released) return@collect
              endpoints = offered
              CallAudio.offered(offered.map { CallOutput(idOf(it), it.name.toString(), kindOf(it)) })
            }
          }
          launch {
            currentCallEndpoint.collect {
              PatchLog.i(TAG, "current endpoint: ${describe(it)}")
              if (!ended && !released) {
                CallAudio.using(idOf(it))
                proximity.screenOffWhenNear(CallAudio.phoneOutputFor(false, kindOf(it)) != null)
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
                PatchLog.i(TAG, "system mute is $systemMuted, the call's is $muted")
                onEvent("mute")
              }
            }
          }
        }
      } catch (e: kotlinx.coroutines.CancellationException) {
        throw e
      } catch (e: Throwable) {
        PatchLog.e(TAG, "Android would not take the call: ${e.message}", e)
        onError("Android would not take the call: ${e.message}")
      }
    }
  }

  /** Let the call go while it is paused or held (Patch paused it, or the system held it): see [release]. */
  fun hold() {
    if (heldBySystem != null) return // already released, and coming back when the other call ends
    wantActive = false
    onHold = true
    release()
  }

  /** Take the call off hold (Patch resumed it): it registers with Telecom again if it was released. */
  fun resume() {
    stopWatchingHold()
    wantActive = true
    // The service calls this on every update; only a held call needs Telecom asked.
    if (!onHold) return
    onHold = false
    if (!released) return
    val name = displayName ?: return
    val to = address ?: return
    released = false
    incoming = false
    outputWatch.stop()
    CallAudio.clear()
    PatchLog.i(TAG, "registering the call with Telecom again")
    register(name, to, CallAttributesCompat.DIRECTION_OUTGOING)
  }

  /**
   * Disconnect the Telecom call without ending the Patch call: Android takes its audio mode,
   * focus and route (a Bluetooth headset's link included) back, so a paused or held call holds
   * none of them. The outputs on offer are still reported, from the phone's own list.
   */
  private fun release() {
    if (released || ended) return
    released = true
    proximity.stop()
    val c = control
    control = null
    CallAudio.clear()
    outputWatch.start()
    if (c == null) return
    releasing = true
    scope.launch {
      try {
        val r = c.disconnect(DisconnectCause(DisconnectCause.LOCAL))
        if (r is CallControlResult.Error) PatchLog.e(TAG, "release refused: ${r.errorCode}")
        else PatchLog.i(TAG, "call released to Android")
      } finally {
        releasing = false
      }
    }
  }

  /**
   * Hang up and let go of everything; the call's route and focus go with it.
   * [cause] says why to Android: a ring declined is REJECTED, one that rang out
   * or was answered elsewhere is MISSED, anything else LOCAL.
   */
  fun end(cause: Int = DisconnectCause.LOCAL) {
    proximity.stop()
    stopWatchingHold()
    outputWatch.stop()
    if (ended) {
      scope.cancel()
      return
    }
    ended = true
    CallAudio.clear()
    val c = control
    control = null
    scope.launch {
      try {
        if (c != null) {
          val r = c.disconnect(DisconnectCause(cause))
          if (r is CallControlResult.Error) PatchLog.e(TAG, "disconnect refused: ${r.errorCode}")
          else PatchLog.i(TAG, "call disconnected")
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
            PatchLog.i(TAG, "the other call has ended; taking the call off hold")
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
      PatchLog.e(TAG, "$what refused: ${r.errorCode}")
      onError("Android refused to ${if (what == "setActive") "resume" else "hold"} the call (${r.errorCode})")
    } else {
      PatchLog.i(TAG, "$what done")
    }
  }

  /**
   * Move the call to the output the user picked; the new current endpoint comes back through
   * [CallAudio]. [done] is told Android's answer to the request: null when it moved the call, else
   * why it did not.
   */
  fun selectEndpoint(id: String, done: (String?) -> Unit) {
    scope.launch {
      val c = control
      val endpoint = endpoints.firstOrNull { idOf(it) == id }
      if (c == null || endpoint == null) {
        done("The call has no audio output $id to move to")
        return@launch
      }
      val r = c.requestEndpointChange(endpoint)
      if (r is CallControlResult.Error) {
        PatchLog.e(TAG, "route change refused: ${r.errorCode}")
        done("Android refused to move the call to ${describe(endpoint)} (${r.errorCode})")
      } else {
        PatchLog.i(TAG, "route change to ${describe(endpoint)} requested")
        done(null)
      }
    }
  }

  private fun followProximity(near: Boolean) {
    val kind = CallAudio.phoneOutputFor(near, CallAudio.currentKind()) ?: return
    if (kind == CallAudio.currentKind()) return
    val target = endpoints.firstOrNull { kindOf(it) == kind } ?: return
    selectEndpoint(idOf(target)) { why -> why?.let { onError(it) } }
  }

  private fun idOf(e: CallEndpointCompat): String = e.identifier.toString()

  private fun kindOf(e: CallEndpointCompat): String =
    when (e.type) {
      CallEndpointCompat.TYPE_EARPIECE -> CallAudio.EARPIECE
      CallEndpointCompat.TYPE_SPEAKER -> CallAudio.SPEAKER
      CallEndpointCompat.TYPE_BLUETOOTH -> CallAudio.BLUETOOTH
      CallEndpointCompat.TYPE_WIRED_HEADSET -> CallAudio.WIRED
      else -> CallAudio.OTHER
    }

  private fun describe(e: CallEndpointCompat): String = "${e.name}(${e.type})"
}
