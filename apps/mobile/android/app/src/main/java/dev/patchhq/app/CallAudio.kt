package dev.patchhq.app

/** One place a call's audio can go, as Telecom names it. */
data class CallOutput(val id: String, val name: String, val kind: String)

/**
 * What Android says about the call's audio: the outputs on offer and the one in
 * use. Telecom owns the route; this carries what it reports to JS ([listener]).
 */
object CallAudio {
  const val EARPIECE = "earpiece"
  const val SPEAKER = "speaker"
  const val BLUETOOTH = "bluetooth"
  const val WIRED = "wired"
  const val OTHER = "other"

  /** A headset is any Bluetooth or wired output. */
  fun isHeadset(kind: String): Boolean = kind == BLUETOOTH || kind == WIRED

  /** Where a call starts: a headset if one is offered, else the speaker, else the earpiece; null when none is. */
  fun <T> chooseStarting(offered: List<T>, kindOf: (T) -> String): T? =
    offered.firstOrNull { isHeadset(kindOf(it)) }
      ?: offered.firstOrNull { kindOf(it) == SPEAKER }
      ?: offered.firstOrNull { kindOf(it) == EARPIECE }

  /**
   * The phone's own output a call belongs on: the earpiece while held to the ear, the speaker
   * otherwise. Null when the call is on a headset or other output, which the phone's position
   * does not decide.
   */
  fun phoneOutputFor(near: Boolean, currentKind: String?): String? =
    if (currentKind == EARPIECE || currentKind == SPEAKER) (if (near) EARPIECE else SPEAKER) else null

  /** [current] is an output's id; null until Android has said. */
  data class Snapshot(
    val outputs: List<CallOutput> = emptyList(),
    val current: String? = null,
    /**
     * The outputs are the phone's own list, read while the call is let go of Telecom (paused or
     * held), not what Telecom offers its call: ready for resuming on a headset, not for opening
     * the microphone.
     */
    val watching: Boolean = false,
  )

  private var snapshot = Snapshot()

  /** Told of every change once the current output is known. */
  @Volatile var listener: ((Snapshot) -> Unit)? = null

  /** The kind of the output in use, null until Android has said. */
  fun currentKind(): String? = snapshot.outputs.firstOrNull { it.id == snapshot.current }?.kind

  fun offered(outputs: List<CallOutput>) = publish(snapshot.copy(outputs = outputs))

  /** What the phone offers while the call is let go: the outputs, and the one a call would take. */
  fun watched(outputs: List<CallOutput>, current: String) =
    publish(Snapshot(outputs, current, watching = true))

  fun using(id: String) = publish(snapshot.copy(current = id))

  fun clear() {
    snapshot = Snapshot()
  }

  private fun publish(next: Snapshot) {
    snapshot = next
    if (next.current != null) listener?.invoke(next)
  }
}
