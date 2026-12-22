package dev.patchhq.app

import android.content.Context
import android.media.session.MediaSession
import android.media.session.PlaybackState

/**
 * A headset's play button on a paused call (spec/07 § Pause). A live call is Telecom's, which takes
 * the button as a hang-up ([TelecomCall] pauses on it). A paused call is let go of Telecom, so the
 * button is a media button again, and Android gives it to the app whose media session last played:
 * this one, which is active only while the call is paused, until something else plays. Play resumes
 * the call.
 */
class CallMediaButton(context: Context, play: () -> Unit) {
  private val session =
    MediaSession(context, "PatchCall").apply {
      setCallback(
        object : MediaSession.Callback() {
          override fun onPlay() = play()
        },
      )
      setPlaybackState(
        PlaybackState.Builder()
          .setActions(PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PLAY_PAUSE)
          .setState(PlaybackState.STATE_PAUSED, 0, 0f)
          .build(),
      )
    }

  fun paused(paused: Boolean) {
    session.isActive = paused
  }

  fun release() = session.release()
}
