package dev.patchhq.app

import android.content.Context
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Handler
import android.os.Looper

/**
 * The outputs the phone offers while a call is let go of Telecom (paused or held, spec/07 § Pause).
 * Telecom reports a call's outputs only for as long as it holds the call, and a held Telecom call
 * would keep the audio mode and the Bluetooth link, so a paused call lets go of it. A headset arriving
 * is what resumes a call that pause held, so the phone's own list is read instead and published
 * through [CallAudio] ([CallAudio.Snapshot.watching]).
 */
class OutputWatch(context: Context) {
  private val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private var on = false

  private val callback =
    object : AudioDeviceCallback() {
      override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>) = publish()

      override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>) = publish()
    }

  fun start() {
    if (on) return
    on = true
    audio.registerAudioDeviceCallback(callback, Handler(Looper.getMainLooper()))
    publish()
  }

  fun stop() {
    if (!on) return
    on = false
    audio.unregisterAudioDeviceCallback(callback)
  }

  private fun publish() {
    // A Bluetooth headset shows as several devices (A2DP, SCO): one output per kind and address.
    val outputs =
      audio
        .getDevices(AudioManager.GET_DEVICES_OUTPUTS)
        .mapNotNull { d ->
          val kind = kindOf(d.type) ?: return@mapNotNull null
          val name = d.productName.toString()
          CallOutput("watch:$kind:${d.address.ifEmpty { name }}", name, kind)
        }
        .distinctBy { it.id }
    val current = CallAudio.chooseStarting(outputs) { it.kind } ?: return
    CallAudio.watched(outputs, current.id)
  }

  companion object {
    /** The call-capable output kind of an Android device type, or null for outputs a call never uses. */
    fun kindOf(type: Int): String? =
      when (type) {
        AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> CallAudio.EARPIECE
        AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> CallAudio.SPEAKER
        AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
        AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
        AudioDeviceInfo.TYPE_BLE_HEADSET -> CallAudio.BLUETOOTH
        AudioDeviceInfo.TYPE_WIRED_HEADSET,
        AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
        AudioDeviceInfo.TYPE_USB_HEADSET -> CallAudio.WIRED
        else -> null
      }
  }
}
