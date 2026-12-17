package dev.patchhq.app

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager

/**
 * Transient-exclusive audio focus held while something listens or speaks outside
 * a call (dictation, read-aloud): other playback pauses and resumes by itself
 * after [release]. [onLost] is told when another app takes the focus.
 */
class TransientFocus(
  ctx: Context,
  private val tag: String,
  private val onLost: ((String) -> Unit)? = null,
) {
  private val manager = ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private var request: AudioFocusRequest? = null

  private val listener =
    AudioManager.OnAudioFocusChangeListener { change ->
      val what =
        when (change) {
          AudioManager.AUDIOFOCUS_LOSS -> "AUDIOFOCUS_LOSS"
          AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> "AUDIOFOCUS_LOSS_TRANSIENT"
          AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> "AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK"
          else -> null
        }
      if (what != null) onLost?.invoke(what)
    }

  fun acquire() {
    if (request != null) return
    val next =
      AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
        .setAudioAttributes(
          AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build(),
        )
        .setWillPauseWhenDucked(false)
        .setOnAudioFocusChangeListener(listener)
        .build()
    val result = manager.requestAudioFocus(next)
    if (result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) request = next
    else PatchLog.w(tag, "audio focus not granted (result=$result)")
  }

  fun release() {
    val held = request ?: return
    request = null
    manager.abandonAudioFocusRequest(held)
  }
}
