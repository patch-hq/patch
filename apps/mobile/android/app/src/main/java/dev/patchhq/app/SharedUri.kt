package dev.patchhq.app

import android.content.Context
import android.content.pm.PackageManager

/**
 * Which streams from outside Patch will open: a share's, or an image pasted
 * into the composer. Any app can send a share or fill the clipboard, and Patch
 * opens the stream with its OWN permissions, so a URI naming Patch's own
 * storage would hand over a file the sender could never read (the credential
 * store). Only another app's content provider is acceptable: it opens the file
 * itself, with its own permissions.
 */
object SharedUri {
  /**
   * Why this URI must not be opened, or null when it may be. Plain strings in,
   * so it has a JVM test.
   */
  fun refusal(scheme: String?, authority: String?, ownAuthorities: Set<String>): String? {
    // Exact match: file:// is read straight off disk, and android.resource:// is not a shared file.
    if (scheme != "content") return "only files another app shares can be attached"
    if (authority.isNullOrEmpty()) return "it names no app to read it from"
    // Android drops a leading "<user id>@" before it looks the provider up.
    if (authority.substringAfterLast('@') in ownAuthorities) {
      return "Patch's own files cannot be attached this way"
    }
    return null
  }

  /** Every content provider this app declares, its libraries' included. */
  fun ownAuthorities(ctx: Context): Set<String> =
    ctx.packageManager
      .getPackageInfo(ctx.packageName, PackageManager.GET_PROVIDERS)
      .providers
      .orEmpty()
      .flatMap { it.authority.orEmpty().split(';') }
      .toSet()
}
