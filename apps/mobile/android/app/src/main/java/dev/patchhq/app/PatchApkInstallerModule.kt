package dev.patchhq.app

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.IntentSender
import android.content.pm.PackageInstaller
import android.net.Uri
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.File
import java.security.MessageDigest
import kotlin.concurrent.thread

/** Installs a new build of this app, or Patch Voice beside it (spec/11 § Mobile updates, src/lib/apkInstall.ts). */
class PatchApkInstallerModule(private val ctx: ReactApplicationContext) :
  ReactContextBaseJavaModule(ctx) {

  override fun getName(): String = "PatchApkInstaller"

  /** The file's sha256, in hex. */
  @ReactMethod
  fun sha256(uri: String, promise: Promise) = inBackground(promise) {
    val digest = MessageDigest.getInstance("SHA-256")
    fileOf(uri).forEachBlock(1 shl 16) { block, size -> digest.update(block, 0, size) }
    promise.resolve(digest.digest().joinToString("") { "%02x".format(it) })
  }

  /** Resolves if the user declines; a finished install of this app replaces this process. */
  @ReactMethod
  fun install(uri: String, packageName: String, promise: Promise) = inBackground(promise) {
    val activity = checkNotNull(ctx.currentActivity) { "Patch is not on screen to ask for the install" }
    val installer = ctx.packageManager.packageInstaller
    val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
    // Whatever the file is, Android installs it only as this package.
    params.setAppPackageName(packageName)
    installer.openSession(installer.createSession(params)).use { session ->
      val apk = fileOf(uri)
      session.openWrite("update.apk", 0, apk.length()).use { out ->
        apk.inputStream().use { it.copyTo(out) }
        session.fsync(out)
      }
      session.commit(resultSender(activity, promise))
    }
  }

  /** Where Android reports: first that the user must confirm, then the outcome. */
  private fun resultSender(activity: Activity, promise: Promise): IntentSender {
    val action = "${ctx.packageName}.APK_INSTALL_RESULT"
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
          activity.startActivity(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java)!!)
          return
        }
        ctx.unregisterReceiver(this)
        when (status) {
          PackageInstaller.STATUS_SUCCESS, PackageInstaller.STATUS_FAILURE_ABORTED -> promise.resolve(null)
          else -> promise.reject(
            "E_APK_INSTALL",
            intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "Android refused the install ($status)",
          )
        }
      }
    }
    ContextCompat.registerReceiver(ctx, receiver, IntentFilter(action), ContextCompat.RECEIVER_NOT_EXPORTED)
    // Mutable: Android adds the outcome to it.
    return PendingIntent.getBroadcast(
      ctx, 0, Intent(action).setPackage(ctx.packageName), PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    ).intentSender
  }

  private fun fileOf(uri: String) = File(requireNotNull(Uri.parse(uri).path) { "not a file: $uri" })

  private fun inBackground(promise: Promise, work: () -> Unit) {
    thread {
      try {
        work()
      } catch (e: Exception) {
        promise.reject("E_APK_INSTALL", e.message ?: e.javaClass.simpleName, e)
      }
    }
  }
}
