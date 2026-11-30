package dev.patchhq.tv

import org.json.JSONObject

/** What the server publishes as `tv-latest.json` (written by CI beside the APK). */
data class PublishedBuild(val version: String, val versionCode: Int, val file: String) {
    companion object {
        fun parse(json: String): PublishedBuild {
            val o = JSONObject(json)
            return PublishedBuild(o.getString("version"), o.getInt("versionCode"), o.getString("file"))
        }
    }

    /** Only a higher version code is an update: the same build, or an older one, is left alone. */
    fun isNewerThan(installedCode: Int): Boolean = versionCode > installedCode
}
