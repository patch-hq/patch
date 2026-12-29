package dev.patchhq.app

import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.OpenableColumns
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.WritableMap
import java.io.File
import java.io.IOException
import java.util.concurrent.atomic.AtomicInteger

/**
 * A file from outside Patch, copied into the app's cache: a share's, or an image pasted into the
 * composer. This is the only way one comes in.
 *
 * Any app can send a share or fill the clipboard, and Patch opens the stream with its OWN
 * permissions, so a URI naming Patch's own storage would hand over a file the sender could never
 * read (the credential store). Only another app's content provider is acceptable: it opens the
 * file itself, with its own permissions.
 *
 * It is copied at once because the sender's grant is temporary, and the composer reads the file
 * later, on Send.
 */
class IncomingFile private constructor(val file: File, private val name: String) {
  /** What JS is given: `{ uri, name, mimeType }`. */
  fun toMap(mimeType: String): WritableMap =
    Arguments.createMap().apply {
      putString("uri", Uri.fromFile(file).toString())
      putString("name", name)
      putString("mimeType", mimeType)
    }

  companion object {
    private const val CACHE_DIR = "incoming"
    private const val CACHE_MAX_AGE_MS = 24L * 60 * 60 * 1000
    private val seq = AtomicInteger(0)

    /**
     * Copy the file at `uri` in, named by its provider or else `fallbackName`. `allowedOwn` is a
     * provider of Patch's own that may be read all the same. Throws with a message for the person
     * that names the file and says why.
     */
    fun copy(ctx: Context, uri: Uri, fallbackName: String, allowedOwn: String? = null): IncomingFile {
      refusal(uri.scheme, uri.authority, ownAuthorities(ctx) - setOfNotNull(allowedOwn))
        ?.let { throw SecurityException("$uri: $it") }
      val shownName = displayName(ctx, uri)
      try {
        val name = (shownName ?: fallbackName).replace('/', '_')
        val now = System.currentTimeMillis()
        val dir = File(ctx.cacheDir, CACHE_DIR).apply { mkdirs() }
        dir.listFiles()?.forEach { if (it.lastModified() < now - CACHE_MAX_AGE_MS) it.delete() }
        val file = File(dir, "$now-${seq.incrementAndGet()}-$name")
        val input = ctx.contentResolver.openInputStream(uri) ?: throw IOException("the sender gave no data")
        input.use { i -> file.outputStream().use { o -> i.copyTo(o) } }
        return IncomingFile(file, name)
      } catch (e: Throwable) {
        throw IOException("${shownName ?: uri}: ${e.message ?: e.javaClass.simpleName}", e)
      }
    }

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
    private fun ownAuthorities(ctx: Context): Set<String> =
      ctx.packageManager
        .getPackageInfo(ctx.packageName, PackageManager.GET_PROVIDERS)
        .providers
        .orEmpty()
        .flatMap { it.authority.orEmpty().split(';') }
        .toSet()

    private fun displayName(ctx: Context, uri: Uri): String? =
      try {
        ctx.contentResolver
          .query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
          ?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
      } catch (_: Throwable) {
        null
      }
  }
}
