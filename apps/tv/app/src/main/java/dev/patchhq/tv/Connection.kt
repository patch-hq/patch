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

/**
 * The TV's control socket to the Patch server (spec/16 § Control WSS): the same
 * `/device/control` every device uses, with the device token as a bearer. It
 * says hello, hands frames up, and reconnects until the server refuses the
 * token (4401) or the TV connected somewhere else (4409), which are final.
 */
/** The 4401 reason for a server that failed checking the token (`AUTH_CLOSE_REASONS.error` in @patch/wire). */
private const val AUTH_ERROR = "auth error"

class Connection(
    private val server: String,
    private val token: String,
    private val deviceId: String,
    private val onFrame: (JSONObject) -> Unit,
    private val onState: (online: Boolean, text: String) -> Unit,
) {
    private val client = OkHttpClient.Builder().pingInterval(15, TimeUnit.SECONDS).build()
    private val main = Handler(Looper.getMainLooper())
    private var socket: WebSocket? = null
    private var stopped = false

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
        socket = client.newWebSocket(
            Request.Builder().url(url).header("Authorization", "Bearer $token").build(),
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
        main.post { onState(false, "Offline: reconnecting ($reason)") }
        main.postDelayed({ if (!stopped) open() }, 2000)
    }
}

/**
 * What the TV says when a close is final, or null when it dials again. Only a
 * refusal (4401) or a TV connected elsewhere (4409) is final; 4401 "auth error"
 * is the server failing while checking the token (spec/10 § Renewal), and a
 * TV's token never expires, so there is nothing to renew.
 */
internal fun finalClose(code: Int, reason: String): String? = when {
    code == 4401 && reason != AUTH_ERROR -> "The server refused this TV's token. Add the TV again in Patch settings."
    code == 4409 -> "This TV is connected somewhere else."
    else -> null
}
