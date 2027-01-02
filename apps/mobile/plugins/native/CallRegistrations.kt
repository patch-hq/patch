package dev.patchhq.app

/**
 * The calls asked of Android, and the one in use. Android takes a call some time after it is asked
 * to, and only then hands over the [C] that can hang it up. So a call let go of in between cannot be
 * hung up yet, and abandoning the request would leave Android holding a call nothing shows or ends:
 * it is hung up when it arrives instead.
 */
class CallRegistrations<C : Any> {
  /** One request to Android; [cause] is why it was let go of, for hanging up a call that arrives afterwards. */
  class Request {
    var cause: Int? = null
      internal set
  }

  private var current: Request? = null
  /** The call in use; null until Android has taken it, and once it is let go of. */
  var control: C? = null
    private set

  fun ask(): Request = Request().also { current = it }

  fun isCurrent(request: Request): Boolean = current === request

  /** Android took the call. False: it was let go of meanwhile, and is the caller's to hang up now. */
  fun arrived(request: Request, call: C): Boolean {
    if (!isCurrent(request)) return false
    control = call
    return true
  }

  /** The call is no longer wanted. Returns it to hang up; null when Android has not taken it, or there is none. */
  fun letGo(cause: Int): C? {
    current?.cause = cause
    current = null
    return control.also { control = null }
  }
}
