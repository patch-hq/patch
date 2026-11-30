package dev.patchhq.tv

import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaController
import android.media.session.MediaSessionManager
import android.media.session.PlaybackState
import android.net.Uri
import android.os.PowerManager

/** What the server asks of the TV (`tv_command`): each returns the sentence to say, or throws the reason it could not. */
class Controller(private val context: Context) {
    private val pm = context.packageManager
    private val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager

    fun status(): String {
        if (!power.isInteractive) return "The TV is in standby."
        val pkg = foregroundPackage()
        val media = pickSession(pkg)
        val appName = pkg?.let { label(it) }
        if (media != null) {
            val st = media.playbackState?.state
            val title = media.metadata?.getString(MediaMetadata.METADATA_KEY_TITLE)
            val name = label(media.packageName)
            val what = if (title != null) " \"$title\"" else ""
            return when (st) {
                PlaybackState.STATE_PLAYING -> "$name is playing$what."
                PlaybackState.STATE_PAUSED -> "$name is paused$what."
                else -> "$name is open$what, not playing."
            }
        }
        return if (appName == null) "The TV is on the home screen." else "$appName is open; nothing is playing."
    }

    fun open(target: String): String {
        wake()
        if (target.startsWith("http://") || target.startsWith("https://")) {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(target)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            val host = Uri.parse(target).host.orEmpty()
            if (host.endsWith("youtube.com") || host == "youtu.be") {
                // Straight into the YouTube app, not a browser.
                for (p in listOf("com.google.android.youtube.tv", "com.google.android.youtube.tvunplugged")) {
                    if (installed(p)) { intent.setPackage(p); break }
                }
            }
            check(intent.resolveActivity(pm) != null) { "Nothing on the TV can open that link." }
            context.startActivity(intent)
            return "Opened the link."
        }
        val apps = launchable()
        val want = target.trim().lowercase()
        val exact = apps.filter { it.first.lowercase() == want }
        val hits = exact.ifEmpty { apps.filter { it.first.lowercase().contains(want) } }
        check(hits.isNotEmpty()) { "No app called \"$target\" on the TV. Apps: ${apps.map { it.first }.sorted().joinToString(", ")}." }
        check(hits.size == 1) { "More than one app matches \"$target\": ${hits.map { it.first }.joinToString(", ")}." }
        context.startActivity(hits[0].second.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        return "Opened ${hits[0].first}."
    }

    fun control(command: String, value: Double?): String {
        when (command) {
            "standby" -> { LockAccessibility.standby(); return "The TV is going to standby." }
            "wake" -> { wake(); return "The TV is awake." }
            "volume" -> {
                val pct = requireNotNull(value) { "volume needs a value from 0 to 100." }
                check(pct in 0.0..100.0) { "Volume is 0 to 100." }
                val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
                val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
                audio.setStreamVolume(AudioManager.STREAM_MUSIC, Math.round(pct / 100.0 * max).toInt(), AudioManager.FLAG_SHOW_UI)
                return "Volume is $pct percent."
            }
        }
        val session = pickSession(foregroundPackage())
            ?: error("Nothing on the TV has a media session to control.")
        val name = label(session.packageName)
        when (command) {
            "play" -> { wake(); session.transportControls.play(); return "Playing on $name." }
            "pause" -> { session.transportControls.pause(); return "Paused $name." }
            "seek" -> {
                val s = requireNotNull(value) { "seek needs a position in seconds." }
                session.transportControls.seekTo((s * 1000).toLong())
                return "Moved $name to ${s.toLong()} seconds."
            }
        }
        error("$command is not a TV command.")
    }

    fun wake() {
        @Suppress("DEPRECATION")
        val lock = power.newWakeLock(
            PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP or PowerManager.ON_AFTER_RELEASE,
            "patchtv:wake",
        )
        lock.acquire(5_000)
    }

    private fun installed(pkg: String) = runCatching { pm.getApplicationInfo(pkg, 0) }.isSuccess

    private fun label(pkg: String): String =
        runCatching { pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString() }.getOrDefault(pkg)

    /** Every app the remote can start, by its name: one query for the launcher entries, not one per app. */
    private fun launchable(): List<Pair<String, Intent>> =
        listOf(Intent.CATEGORY_LEANBACK_LAUNCHER, Intent.CATEGORY_LAUNCHER)
            .flatMap { category ->
                pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(category), 0)
            }
            .filter { it.activityInfo.packageName != context.packageName }
            .distinctBy { it.activityInfo.packageName }
            .map { r ->
                val intent = pm.getLeanbackLaunchIntentForPackage(r.activityInfo.packageName)
                    ?: pm.getLaunchIntentForPackage(r.activityInfo.packageName)
                    ?: Intent(Intent.ACTION_MAIN).setClassName(r.activityInfo.packageName, r.activityInfo.name)
                r.loadLabel(pm).toString() to intent
            }

    /** The app on screen, from usage access: the latest app that came forward and has not gone back. */
    fun foregroundPackage(): String? {
        val usage = context.getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
        val now = System.currentTimeMillis()
        val events = usage.queryEvents(now - 6 * 3600_000L, now)
        val e = UsageEvents.Event()
        var current: String? = null
        while (events.hasNextEvent()) {
            events.getNextEvent(e)
            when (e.eventType) {
                UsageEvents.Event.ACTIVITY_RESUMED -> current = e.packageName
                UsageEvents.Event.ACTIVITY_PAUSED, UsageEvents.Event.ACTIVITY_STOPPED -> if (e.packageName == current) current = null
            }
        }
        return current?.takeIf { it != context.packageName }
    }

    private fun sessions(): List<MediaController> {
        val msm = context.getSystemService(Context.MEDIA_SESSION_SERVICE) as MediaSessionManager
        return try {
            msm.getActiveSessions(ComponentName(context, MediaListener::class.java))
        } catch (e: SecurityException) {
            throw IllegalStateException("The Patch TV media access is not switched on, so the TV's playing media cannot be read.")
        }
    }

    /** The session of the app on screen, else the one playing, else the first. */
    private fun pickSession(foreground: String?): MediaController? {
        val all = sessions()
        return all.firstOrNull { it.packageName == foreground }
            ?: all.firstOrNull { it.playbackState?.state == PlaybackState.STATE_PLAYING }
            ?: all.firstOrNull()
    }
}
