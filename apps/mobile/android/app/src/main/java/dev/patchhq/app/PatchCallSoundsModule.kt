package dev.patchhq.app

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.MediaPlayer
import android.net.Uri
import android.util.Log
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * The call's own sounds (`NativeModules.PatchCallSounds`, spec/07 § Call
 * sounds): connecting, connected, reconnecting, ended and the rest, played from
 * the bundled files by src/lib/callSounds.ts.
 *
 * They are part of the call, so they play as the call's own audio usage
 * (USAGE_VOICE_COMMUNICATION, routed with the call to a headset) and
 * take no audio focus of their own. A player that asked for focus would lose it
 * to the call the moment the call took its own — which is what silenced the
 * connecting sound a few milliseconds after it started — and would in turn
 * take it from the call's microphone each time a cue played.
 *
 * They play on the call's route from the first moment. Until Android has
 * reported the call's route (VoiceAudioService.route), a sound is pinned to
 * where the call is about to be: the headset when one is connected, else the
 * earpiece — otherwise outside a call's audio mode it would come out of the
 * speaker and hop when the call took over. Once the route is known the pin is
 * dropped ([followCallRoute]) and the sounds follow the call, so the
 * speakerphone button moves them with it.
 *
 * Every sound is prepared once at app start (`preload`) and kept ready, so
 * starting one is a bare `start()` with no file open, decode or prepare in
 * between: the connecting sound has to begin on the press, not a few seconds
 * after it. A looping one plays until stopped. NO FALLBACK: a sound that cannot
 * be loaded, or that was never preloaded, rejects.
 */
class PatchCallSoundsModule(private val ctx: ReactApplicationContext) :
  ReactContextBaseJavaModule(ctx) {

  companion object {
    const val TAG = "patch-voice"

    @Volatile private var live: PatchCallSoundsModule? = null

    /** The call's route is now known: let every sound follow the call instead of the pin. */
    fun followCallRoute() {
      live?.unpinAll()
    }

    private val HEADSET_TYPES =
      setOf(
        AudioDeviceInfo.TYPE_WIRED_HEADSET,
        AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
        AudioDeviceInfo.TYPE_USB_HEADSET,
        AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
        AudioDeviceInfo.TYPE_BLE_HEADSET,
      )
  }

  init {
    live = this
  }

  /** Where a call that has not yet reported its route is heading: a headset if connected, else the earpiece. */
  private fun expectedDevice(): AudioDeviceInfo {
    val manager = ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    val outputs = manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
    return outputs.firstOrNull { it.type in HEADSET_TYPES }
      ?: outputs.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE }
      ?: throw IllegalStateException("this phone lists no earpiece to play call sounds on")
  }

  private fun unpinAll() {
    synchronized(players) { for (p in players.values) p.setPreferredDevice(null) }
    Log.i(TAG, "call sounds follow the call's route")
  }

  private val players = HashMap<String, MediaPlayer>()

  override fun getName(): String = "PatchCallSounds"

  /**
   * The bundled file behind `uri`: a `file://` (or other scheme) URI as an
   * update ships it, or the bare resource name an embedded asset resolves to.
   */
  private fun source(uri: String): Uri {
    if (uri.contains("://")) return Uri.parse(uri)
    val id = ctx.resources.getIdentifier(uri, "raw", ctx.packageName)
    if (id == 0) throw IllegalArgumentException("no bundled sound called $uri")
    return Uri.parse("android.resource://${ctx.packageName}/$id")
  }

  private fun prepared(uri: String, loop: Boolean): MediaPlayer {
    val p = MediaPlayer()
    try {
      p.setAudioAttributes(
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
          .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
          .build()
      )
      p.setDataSource(ctx, source(uri))
      p.isLooping = loop
      p.prepare()
    } catch (e: Throwable) {
      p.release()
      throw e
    }
    return p
  }

  /** Prepare the sound `name` from `uri`, replacing any earlier copy. Called for each at app start. */
  @ReactMethod
  fun preload(name: String, uri: String, loop: Boolean, promise: Promise) {
    try {
      val p = prepared(uri, loop)
      synchronized(players) { players.put(name, p) }?.release()
      promise.resolve(null)
    } catch (e: Throwable) {
      Log.e(TAG, "call sound: $name preload failed: ${e.message}")
      promise.reject("call_sound_failed", e.message, e)
    }
  }

  private fun ready(name: String): MediaPlayer =
    synchronized(players) { players[name] }
      ?: throw IllegalStateException("call sound $name was not preloaded")

  /** Start `name` from the top; a looping one plays until stopped. */
  @ReactMethod
  fun start(name: String, promise: Promise) {
    try {
      val p = ready(name)
      // A sound before the route is known is pinned to where the call is heading.
      if (VoiceAudioService.route == null) {
        val device = expectedDevice()
        if (!p.setPreferredDevice(device)) throw IllegalStateException("could not pin $name to ${device.type}")
      } else {
        p.setPreferredDevice(null)
      }
      if (p.isPlaying) {
        // A one-off already sounding restarts; a loop already playing goes on.
        if (!p.isLooping) p.seekTo(0)
      } else {
        p.seekTo(0)
        p.start()
      }
      promise.resolve(null)
    } catch (e: Throwable) {
      Log.e(TAG, "call sound: $name failed: ${e.message}")
      promise.reject("call_sound_failed", e.message, e)
    }
  }

  @ReactMethod
  fun stop(name: String, promise: Promise) {
    try {
      val p = ready(name)
      if (p.isPlaying) p.pause()
      p.seekTo(0)
      promise.resolve(null)
    } catch (e: Throwable) {
      promise.reject("call_sound_failed", e.message, e)
    }
  }

  override fun invalidate() {
    if (live === this) live = null
    synchronized(players) {
      for (p in players.values) p.release()
      players.clear()
    }
    super.invalidate()
  }
}
