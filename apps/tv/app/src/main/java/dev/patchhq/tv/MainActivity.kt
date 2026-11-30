package dev.patchhq.tv

import android.annotation.SuppressLint
import android.app.Activity
import android.os.Bundle
import android.view.KeyEvent
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.TextView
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
            setContentView(TextView(this).apply { text = "Patch TV is not set up. Add this TV in Patch settings and run the setup steps."; textSize = 28f; setPadding(80, 80, 80, 80) })
            return
        }
        TvService.start(this)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        val view = WebView(this)
        web = view
        view.settings.javaScriptEnabled = true
        view.settings.domStorageEnabled = true
        view.settings.mediaPlaybackRequiresUserGesture = false
        view.addJavascriptInterface(Bridge(prefs), "PatchTv")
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

    /** What the display page calls (`window.PatchTv`): its token, and its own frames for the server. */
    private class Bridge(private val prefs: Prefs) {
        @JavascriptInterface fun token(): String = prefs.token ?: ""

        @JavascriptInterface fun send(frameJson: String) {
            TvService.instance?.sendFrame(JSONObject(frameJson))
        }
    }
}
