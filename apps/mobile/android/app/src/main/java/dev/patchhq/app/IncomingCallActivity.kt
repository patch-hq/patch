package dev.patchhq.app

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import java.lang.ref.WeakReference

/**
 * Patch's own ringing screen (spec/15 § Incoming call), shown over the lock
 * screen by the ring's full-screen intent: the app's icon, the chat's name,
 * `Patch call`, the agent's reason, and round Decline and Answer buttons
 * (design/native-incoming-call/). Drawn natively so it is up before the app's
 * JS has loaded. The heads-up's Answer comes here too ([ACTION_ANSWER]), so the
 * call opens in the app the same way from either.
 */
class IncomingCallActivity : Activity() {
  companion object {
    const val ACTION_ANSWER = "dev.patchhq.app.ring.ANSWER"
    private const val EXTRA_CHAT = "chat"
    private const val EXTRA_TITLE = "title"
    private const val TAG = "PatchRing"

    private var shown: WeakReference<IncomingCallActivity>? = null

    fun intent(ctx: Context, ring: Ring, action: String?): Intent =
      Intent(ctx, IncomingCallActivity::class.java).apply {
        this.action = action ?: "dev.patchhq.app.ring.SHOW.${ring.callId}"
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION
        putExtra(VoiceAudioService.EXTRA_CALL_ID, ring.callId)
        putExtra(EXTRA_CHAT, ring.chatId)
        putExtra(EXTRA_TITLE, ring.title)
        putExtra(VoiceAudioService.EXTRA_REASON, ring.reason)
      }

    /** The ring is over: its screen goes. */
    fun ringEnded(callId: String) {
      val a = shown?.get() ?: return
      if (a.callId == callId) a.runOnUiThread { a.finish() }
    }

    /** Open the answered call's chat in the app, where JS starts the call. */
    fun openCall(ctx: Context, ring: Ring) {
      val open =
        Intent(Intent.ACTION_VIEW, Uri.parse(CallNotificationText.chatLink(ring.chatId))).apply {
          setPackage(ctx.packageName)
          flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
      try {
        ctx.startActivity(open)
      } catch (e: Throwable) {
        PatchLog.e(TAG, "could not open the answered call's chat: ${e.message}", e)
      }
    }
  }

  private var callId: String? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setShowWhenLocked(true)
    setTurnScreenOn(true)
    shown = WeakReference(this)
    handle(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    handle(intent)
  }

  override fun onDestroy() {
    if (shown?.get() === this) shown = null
    super.onDestroy()
  }

  private fun handle(intent: Intent) {
    val id = intent.getStringExtra(VoiceAudioService.EXTRA_CALL_ID)
    val chat = intent.getStringExtra(EXTRA_CHAT)
    if (id == null || chat == null || VoiceAudioService.rings.ringing(id) == null) {
      PatchLog.w(TAG, "ringing screen for $id, which is not ringing")
      finish()
      return
    }
    callId = id
    val ring =
      Ring(
        callId = id,
        chatId = chat,
        title = intent.getStringExtra(EXTRA_TITLE) ?: getString(applicationInfo.labelRes),
        reason = intent.getStringExtra(VoiceAudioService.EXTRA_REASON),
      )
    if (intent.action == ACTION_ANSWER) answer(ring) else draw(ring)
  }

  private fun service(action: String, id: String) {
    startService(
      Intent(this, VoiceAudioService::class.java).apply {
        this.action = action
        putExtra(VoiceAudioService.EXTRA_CALL_ID, id)
      }
    )
  }

  /** Answer, then open the chat; on a locked phone Android asks to unlock first. */
  private fun answer(ring: Ring) {
    service(VoiceAudioService.ACTION_ANSWER, ring.callId)
    openCall(this, ring)
    val keyguard = getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
    if (keyguard.isKeyguardLocked) keyguard.requestDismissKeyguard(this, null)
    finish()
  }

  private fun decline(ring: Ring) {
    service(VoiceAudioService.ACTION_DECLINE, ring.callId)
    finish()
  }

  private fun dp(v: Int): Int =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()

  private fun text(t: String, size: Float, color: Int, serif: Boolean = false): TextView =
    TextView(this).apply {
      text = t
      setTextColor(color)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
      gravity = Gravity.CENTER
      if (serif) typeface = Typeface.create(Typeface.SERIF, Typeface.NORMAL)
    }

  private fun button(label: String, color: Int, icon: Int, rotate: Float, onTap: () -> Unit): View =
    LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      contentDescription = label
      val disc =
        ImageView(this@IncomingCallActivity).apply {
          setImageResource(icon)
          setColorFilter(Color.WHITE)
          rotation = rotate
          scaleType = ImageView.ScaleType.CENTER_INSIDE
          setPadding(dp(20), dp(20), dp(20), dp(20))
          background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(color) }
        }
      addView(disc, LinearLayout.LayoutParams(dp(72), dp(72)))
      addView(
        text(label, 14f, Color.parseColor("#C6C2BA")),
        LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT)
          .apply { topMargin = dp(10) },
      )
      setOnClickListener { onTap() }
      disc.setOnClickListener { onTap() }
    }

  private fun draw(ring: Ring) {
    val root =
      LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setBackgroundColor(Color.parseColor("#14130F"))
        setPadding(dp(28), dp(96), dp(28), dp(72))
      }
    val icon =
      ImageView(this).apply {
        setImageResource(applicationInfo.icon)
        scaleType = ImageView.ScaleType.FIT_CENTER
      }
    root.addView(icon, LinearLayout.LayoutParams(dp(84), dp(84)).apply { gravity = Gravity.CENTER_HORIZONTAL })
    root.addView(
      text(ring.title, 30f, Color.parseColor("#EFEDE9"), serif = true),
      LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
        .apply { topMargin = dp(22) },
    )
    root.addView(
      text("Patch call", 15f, Color.parseColor("#928D84")),
      LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
        .apply { topMargin = dp(6) },
    )
    ring.reason?.let {
      root.addView(
        text(it, 17f, Color.parseColor("#C6C2BA")).apply { maxLines = 6 },
        LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
          .apply { topMargin = dp(28) },
      )
    }
    root.addView(View(this), LinearLayout.LayoutParams(1, 0, 1f))
    val buttons = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
    val half = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
    buttons.addView(
      button("Decline", Color.parseColor("#C8432C"), android.R.drawable.ic_menu_call, 135f) { decline(ring) },
      half,
    )
    buttons.addView(
      button("Answer", Color.parseColor("#3F8F3A"), android.R.drawable.ic_menu_call, 0f) { answer(ring) },
      LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f),
    )
    root.addView(buttons)
    setContentView(root)
  }
}
