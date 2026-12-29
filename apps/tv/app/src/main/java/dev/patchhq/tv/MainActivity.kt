package dev.patchhq.tv

import android.annotation.SuppressLint
import android.app.Activity
import android.os.Bundle
import android.view.KeyEvent
import android.view.WindowManager
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.TextView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

/**
 * The TV's screen (spec/16 § Screens): Patch's own display page in a WebView,
 * drawn from the frames the service hands it. It owns no connection, so it can
 * come and go while the service stays up. Back leaves it, back to the app that
 * was on screen.
 */
class MainActivity : Activity() {
    private var web: WebView? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val prefs = Prefs(this)
        val server = prefs.server
        if (server == null || prefs.token == null) {
            say("Patch TV is not set up. Add this TV in Patch settings and run the setup steps.")
            return
        }
        TvService.start(this)
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            say("Patch TV cannot show its display: Android System WebView on this TV is too old. Update it from the Play Store.")
            return
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        val view = WebView(this)
        web = view
        view.settings.javaScriptEnabled = true
        view.settings.domStorageEnabled = true
        view.settings.mediaPlaybackRequiresUserGesture = false
        // The channel exists only in frames at the server's origin. A page an agent wrote is drawn in
        // a sandboxed frame, whose origin is opaque and matches no rule.
        val origin = originOf(server)
        WebViewCompat.addWebMessageListener(view, "PatchTvChannel", setOf(origin)) { _, message, sourceOrigin, isMainFrame, reply ->
            check(isMainFrame && originOf(sourceOrigin.toString()) == origin) { "A message for the TV app from outside the display page ($sourceOrigin)" }
            val o = JSONObject(requireNotNull(message.data) { "A message for the TV app with no text" })
            when (val kind = o.getString("kind")) {
                "token" -> reply.postMessage(requireNotNull(prefs.token))
                "frame" -> TvService.instance?.sendFrame(o.getJSONObject("frame"))
                else -> error("An unknown message for the TV app: $kind")
            }
        }
        // What the page shows the server on a call of its own: the token, and the proof only the app can make.
        val credential = Credential(prefs)
        WebViewCompat.addWebMessageListener(view, "PatchTvCredential", setOf(origin)) { _, _, sourceOrigin, isMainFrame, reply ->
            check(isMainFrame && originOf(sourceOrigin.toString()) == origin) { "The TV's token asked for from outside the display page ($sourceOrigin)" }
            val shown = requireNotNull(credential.show())
            reply.postMessage(JSONObject().put("token", shown.token).put("proof", shown.proof).toString())
        }
        view.webViewClient = object : WebViewClient() {
            override fun onPageFinished(v: WebView, url: String) = TvService.replay()
        }
        TvService.sink = { js -> runOnUiThread { view.evaluateJavascript(js, null) } }
        setContentView(view)
        view.loadUrl("$server/app/screen.html")
    }

    override fun onDestroy() {
        TvService.sink = null
        web?.destroy()
        super.onDestroy()
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (keyCode == KeyEvent.KEYCODE_BACK) {
            finish()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    private fun say(message: String) {
        setContentView(TextView(this).apply { text = message; textSize = 28f; setPadding(80, 80, 80, 80) })
    }
}
