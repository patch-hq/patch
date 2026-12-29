package dev.patchhq.tv

import android.os.Handler
import android.os.Looper
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/** The 4401 reasons that do not refuse the token (`AUTH_CLOSE_REASONS` in @patch/wire). */
private const val AUTH_ERROR = "auth error"
private const val AUTH_EXPIRED = "credential expired"

private const val REDIAL_MS = 2000L
/** How long a token that ran out and was not renewed waits before it is tried again. */
private const val RENEWAL_RETRY_MS = 60_000L

/**
 * The TV's control socket to the Patch server (spec/16 § Control WSS): the same
 * `/device/control` every device uses, with the device token as a bearer and
 * the proof of the TV's key beside it. It says hello, hands frames up, and
 * reconnects until the server refuses the token (4401) or the TV connected
 * somewhere else (4409), which are final.
 */
class Connection(
    private val server: String,
    private val credential: Credential,
    private val deviceId: String,
    private val onFrame: (JSONObject) -> Unit,
    private val onState: (online: Boolean, text: String) -> Unit,
) {
    private val client = OkHttpClient.Builder().pingInterval(15, TimeUnit.SECONDS).build()
    private val main = Handler(Looper.getMainLooper())
    private var socket: WebSocket? = null
    private var stopped = false
    /** What the server last said was wrong on this socket: it says why before it closes one. */
    @Volatile private var said: String? = null

    fun start() {
        stopped = false
        open()
    }

    fun stop() {
        stopped = true
        socket?.close(1000, "stopping")
        socket = null
    }

    fun send(frame: JSONObject): Boolean = socket?.send(frame.toString()) ?: false

    private fun open() {
        val url = server.replaceFirst("https://", "wss://").replaceFirst("http://", "ws://") + "/device/control"
        val shown = credential.show() ?: return
        said = null
        socket = client.newWebSocket(
            Request.Builder().url(url).header("Authorization", "Bearer ${shown.token}")
                .apply { shown.proof?.let { header(PROOF_HEADER, it) } }.build(),
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    webSocket.send(
                        JSONObject().put("type", "hello").put("deviceId", deviceId)
                            .put("fwVersion", BuildConfig.VERSION_NAME).put("muted", false).toString(),
                    )
                    main.post { onState(true, "Connected") }
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    val frame = JSONObject(text)
                    if (frame.getString("type") == "error") said = frame.getString("message")
                    main.post { onFrame(frame) }
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = closed(webSocket, code, reason)

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    closed(webSocket, -1, t.message ?: "connection failed")
                }
            },
        )
    }

    private fun closed(webSocket: WebSocket, code: Int, reason: String) {
        if (webSocket !== socket || stopped) return
        val final = finalClose(code, reason)
        if (final != null) {
            stopped = true
            main.post { onState(false, final) }
            return
        }
        val why = said.takeIf { code == 4401 } ?: "Offline: reconnecting ($reason)"
        main.post { onState(false, why) }
        if (code != 4401 || reason != AUTH_EXPIRED) return redial(REDIAL_MS)
        thread { redial(if (credential.keep(server)) REDIAL_MS else RENEWAL_RETRY_MS) }
    }

    private fun redial(afterMs: Long) {
        main.postDelayed({ if (!stopped) open() }, afterMs)
    }
}

/**
 * What the TV says when a close is final, or null when it dials again. Only a
 * refusal (4401) or a TV connected elsewhere (4409) is final; 4401 "auth error"
 * is the server failing while checking the token or missing the proof of its
 * key, and "credential expired" a token to renew (spec/10 § Renewal).
 */
internal fun finalClose(code: Int, reason: String): String? = when {
    code == 4401 && reason != AUTH_ERROR && reason != AUTH_EXPIRED -> "The server refused this TV's token. Add the TV again in Patch settings."
    code == 4409 -> "This TV is connected somewhere else."
    else -> null
}
