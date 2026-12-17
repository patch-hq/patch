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

  /** Where a call starts: a headset if one is offered, else the earpiece; null when neither is. */
  fun <T> chooseStarting(offered: List<T>, kindOf: (T) -> String): T? =
    offered.firstOrNull { isHeadset(kindOf(it)) } ?: offered.firstOrNull { kindOf(it) == EARPIECE }

  /** [current] is an output's id; null until Android has said. */
  data class Snapshot(val outputs: List<CallOutput> = emptyList(), val current: String? = null)

  private var snapshot = Snapshot()

  /** Told of every change once the current output is known. */
  @Volatile var listener: ((Snapshot) -> Unit)? = null

  fun offered(outputs: List<CallOutput>) = publish(snapshot.copy(outputs = outputs))

  fun using(id: String) = publish(snapshot.copy(current = id))

  fun clear() {
    snapshot = Snapshot()
  }

  private fun publish(next: Snapshot) {
    snapshot = next
    if (next.current != null) listener?.invoke(next)
  }
}
