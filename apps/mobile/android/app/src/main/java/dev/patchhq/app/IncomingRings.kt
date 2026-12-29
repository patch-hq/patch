package dev.patchhq.app

import org.json.JSONObject

/** An agent's call ringing on this phone (spec/15 § Incoming call). */
data class Ring(
  val callId: String,
  val chatId: String,
  /** The calling chat's name: the caller the ring names. */
  val title: String,
  /** Why the agent rang; null when it gave no reason. */
  val reason: String?,
  /** Rung over a call this phone already holds: a notification only, no second Telecom call. */
  val overCall: Boolean = false,
  val answered: Boolean = false,
)

/**
 * Which ring is up, and which have finished, kept apart from Android so it can be
 * tested without a device. One ring at a time. A call rings once however often JS
 * asks; a ring that has finished (answered, declined, rung out, ended elsewhere)
 * never rings again.
 */
class RingBook(private val keep: Int = 50) {
  var current: Ring? = null
    private set
  private val finished = LinkedHashSet<String>()

  /** Whether [callId] should start ringing now. */
  fun shouldRing(callId: String): Boolean =
    current == null && callId !in finished

  fun start(ring: Ring) {
    require(shouldRing(ring.callId)) { "ring ${ring.callId} cannot start" }
    current = ring
  }

  /** The current ring, if it is [callId]. */
  fun ringing(callId: String): Ring? = current?.takeIf { it.callId == callId }

  fun answered(callId: String): Ring? {
    val r = ringing(callId) ?: return null
    return r.copy(answered = true).also { current = it }
  }

  /** [callId] is over: it stops being current, and it never rings again. */
  fun finish(callId: String) {
    finished.remove(callId)
    finished.add(callId)
    while (finished.size > keep) finished.remove(finished.first())
    if (current?.callId == callId) current = null
  }
}

/**
 * The data an Expo push carries on Android: as JSON in `body`, or, in a data-only push,
 * that way or flat, so both are read.
 */
class PushData private constructor(private val body: JSONObject) {
  companion object {
    fun of(raw: Map<String, String>): PushData? {
      val wrapped = raw["body"]?.let { runCatching { JSONObject(it) }.getOrNull() }
      val body = wrapped ?: raw.takeIf { it.containsKey("kind") }?.let { JSONObject(it) } ?: return null
      return PushData(body)
    }
  }

  private fun field(name: String): String? = body.optString(name, "").takeIf { it.isNotEmpty() }

  val kind: String? get() = field("kind")
  val timerId: String? get() = field("timerId")
  val autoAnswer: Boolean get() = field("autoAnswer") == "true"
}
