package dev.patchhq.app

/**
 * Which shared streams Patch will open. Any app can send the share intent, and
 * Patch opens the stream with its OWN permissions, so a URI naming Patch's own
 * storage would hand over a file the sender could never read (the credential
 * store). Only another app's content provider is acceptable: it opens the file
 * itself, with its own permissions. Plain strings in, so it has a JVM test.
 */
object SharedUri {
  /** Why this URI must not be opened, or null when it may be. */
  fun refusal(scheme: String?, authority: String?, ownAuthorities: Set<String>): String? {
    // Exact match: file:// is read straight off disk, and android.resource:// is not a shared file.
    if (scheme != "content") return "only files another app shares can be attached"
    if (authority.isNullOrEmpty()) return "the share names no app to read it from"
    // Android drops a leading "<user id>@" before it looks the provider up.
    if (authority.substringAfterLast('@') in ownAuthorities) {
      return "a share cannot name Patch's own files"
    }
    return null
  }
}
