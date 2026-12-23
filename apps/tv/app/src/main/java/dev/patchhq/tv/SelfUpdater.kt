package dev.patchhq.tv

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File

/**
 * Updates the app from the server's published build (spec/11), like the phone
 * app: look at start and every few hours, download what is newer and install
 * it. The first install was made with this app named as the installer (setup
 * does that), so Android takes the update without asking.
 */
object SelfUpdater {
    private val client = OkHttpClient()

    fun check(context: Context, prefs: Prefs) {
        val server = prefs.server ?: return
        try {
            val latest = fetch(server, "tv-latest.json") { PublishedBuild.parse(it.string()) }
            if (!latest.isNewerThan(BuildConfig.VERSION_CODE)) {
                prefs.updateStatus = "Up to date (${BuildConfig.VERSION_NAME})"
                return
            }
            prefs.updateStatus = "Downloading ${latest.version}"
            val apk = File(context.cacheDir, "update.apk")
            fetch(server, latest.file) { body -> apk.outputStream().use { out -> body.byteStream().copyTo(out) } }
            install(context, apk)
            prefs.updateStatus = "Installing ${latest.version}"
        } catch (e: Exception) {
            prefs.updateStatus = "Update check failed: ${e.message}"
        }
    }

    private fun <T> fetch(server: String, name: String, read: (okhttp3.ResponseBody) -> T): T {
        client.newCall(Request.Builder().url("$server/api/download/$name").build()).execute().use { res ->
            check(res.isSuccessful) { "$name: ${res.code}" }
            return read(res.body ?: error("$name: empty"))
        }
    }

    private fun install(context: Context, apk: File) {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        // The address may be unencrypted: whatever comes back may only ever replace this app.
        params.setAppPackageName(context.packageName)
        params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        val id = installer.createSession(params)
        installer.openSession(id).use { session ->
            apk.inputStream().use { input ->
                session.openWrite("update.apk", 0, apk.length()).use { out ->
                    input.copyTo(out)
                    session.fsync(out)
                }
            }
            val pending = PendingIntent.getBroadcast(
                context, id, Intent(context, UpdateResultReceiver::class.java), PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            session.commit(pending.intentSender)
        }
    }
}

/** The installer's answer: success restarts the app; anything else is kept as the status. */
class UpdateResultReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val prefs = Prefs(context)
        when (val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, -1)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                prefs.updateStatus = "Waiting for approval on the TV"
                @Suppress("DEPRECATION")
                val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                confirm?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)?.let { context.startActivity(it) }
            }
            PackageInstaller.STATUS_SUCCESS -> prefs.updateStatus = "Updated"
            else -> prefs.updateStatus = "Update failed ($status): ${intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)}"
        }
    }
}
