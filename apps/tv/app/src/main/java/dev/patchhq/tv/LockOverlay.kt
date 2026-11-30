package dev.patchhq.tv

import android.content.Context
import android.graphics.Color
import android.graphics.PixelFormat
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.GridLayout
import android.widget.LinearLayout
import android.widget.TextView

/**
 * The bedtime lock: a full-screen window over every app that asks for the PIN
 * (display over other apps). It is a keypad the remote's arrow keys and OK work
 * on. Back is swallowed; Home cannot be, but the lock stays drawn over the home
 * screen, and the accessibility service puts it back whenever another window
 * takes the screen.
 */
class LockOverlay(private val context: Context, private val onPin: (String) -> Boolean, private val onUnlocked: () -> Unit) {
    private val wm = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    private val main = Handler(Looper.getMainLooper())
    private var root: View? = null
    private var entered = ""
    private var wrong = 0
    private var lockedOutUntil = 0L
    private lateinit var dots: TextView
    private lateinit var message: TextView
    private lateinit var keys: List<Button>

    val isShown: Boolean get() = root != null

    fun show(reason: String) {
        if (root != null) {
            message.text = reason
            return
        }
        val view = build(reason)
        wm.addView(
            view,
            WindowManager.LayoutParams(
                WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_FULLSCREEN or
                    WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON,
                PixelFormat.OPAQUE,
            ),
        )
        root = view
        keys.first().requestFocus()
    }

    /** Draw it again on top: another window took the screen. */
    fun bringBack() {
        val v = root ?: return
        val reason = message.text.toString()
        hide()
        show(reason)
        entered = ""
        v.invalidate()
    }

    fun hide() {
        root?.let { runCatching { wm.removeView(it) } }
        root = null
        entered = ""
    }

    private fun refresh() {
        dots.text = "●".repeat(entered.length).ifEmpty { " " }
    }

    private fun press(label: String) {
        val now = System.currentTimeMillis()
        if (now < lockedOutUntil) return
        when (label) {
            "⌫" -> entered = entered.dropLast(1)
            "OK" -> submit()
            else -> if (entered.length < 8) entered += label
        }
        refresh()
    }

    private fun submit() {
        if (entered.length < 4) {
            message.text = "The PIN is 4 to 8 digits."
            return
        }
        val pin = entered
        entered = ""
        if (onPin(pin)) {
            wrong = 0
            hide()
            onUnlocked()
            return
        }
        wrong++
        message.text = if (wrong % 5 == 0) {
            lockedOutUntil = System.currentTimeMillis() + 30_000
            main.postDelayed({ message.text = "Enter the PIN." }, 30_000)
            "Too many tries. Wait 30 seconds."
        } else {
            "Wrong PIN."
        }
    }

    private fun build(reason: String): View {
        val frame = object : FrameLayout(context) {
            override fun dispatchKeyEvent(event: KeyEvent): Boolean {
                if (event.keyCode == KeyEvent.KEYCODE_BACK) return true
                if (event.action == KeyEvent.ACTION_DOWN && event.keyCode in KeyEvent.KEYCODE_0..KeyEvent.KEYCODE_9) {
                    press((event.keyCode - KeyEvent.KEYCODE_0).toString())
                    return true
                }
                return super.dispatchKeyEvent(event)
            }
        }
        frame.setBackgroundColor(Color.BLACK)
        frame.isFocusable = false
        val column = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
        }
        fun label(text: String, size: Float): TextView = TextView(context).apply {
            this.text = text
            textSize = size
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
        }
        column.addView(label("Bedtime", 40f))
        message = label(reason, 22f).apply { setPadding(0, 16, 0, 16) }
        column.addView(message)
        dots = label(" ", 36f)
        column.addView(dots)
        val grid = GridLayout(context).apply { columnCount = 3; setPadding(0, 24, 0, 0) }
        val labels = listOf("1", "2", "3", "4", "5", "6", "7", "8", "9", "⌫", "0", "OK")
        keys = labels.map { l ->
            Button(context).apply {
                text = l
                textSize = 24f
                isFocusable = true
                setOnClickListener { press(l) }
                grid.addView(this, GridLayout.LayoutParams().apply { width = 160; height = 120; setMargins(8, 8, 8, 8) })
            }
        }
        column.addView(grid, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        frame.addView(column, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        refresh()
        return frame
    }
}
