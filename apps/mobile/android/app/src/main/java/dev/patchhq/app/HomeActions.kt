package dev.patchhq.app

import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.annotation.StringRes
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

/** How sending an answer from the home screen is going. */
enum class Delivery(@StringRes val text: Int, val canAnswer: Boolean) {
  SENDING(R.string.home_sending, false),
  FAILED(R.string.home_not_sent, true),
  REFUSED(R.string.home_refused, false),
  SENT(R.string.home_sent, false),
}

/** The answers on their way, each told how it ended exactly once. */
object HomeActions {
  private val settling = HashMap<String, (Delivery) -> Unit>()
  /** By request: what the One chat widget says of an Approve or Deny. */
  private val decisions = HashMap<String, Delivery>()

  @Synchronized
  fun deliveryOf(requestId: String): Delivery? = decisions[requestId]

  /** [action] is what the JS task `PatchHomeAction` takes (src/lib/homeActions.ts). */
  fun send(context: Context, actionId: String, action: Bundle, settled: (Delivery) -> Unit) {
    synchronized(this) { settling[actionId] = settled }
    action.putString("actionId", actionId)
    try {
      HomeActionService.start(context, action)
    } catch (e: RuntimeException) {
      PatchLog.e(TAG, "Android refused to run a widget's action: ${e.message}", e)
      settle(actionId, Delivery.FAILED)
    }
  }

  fun decide(context: Context, requestId: String, action: Bundle) {
    fun note(delivery: Delivery) {
      synchronized(this) { decisions[requestId] = delivery }
      HomeWidgets.redraw(context, OneChatWidgetProvider())
    }
    note(Delivery.SENDING)
    send(context, "$requestId/${action.getString("decision")}", action, ::note)
  }

  fun settle(actionId: String, delivery: Delivery) {
    synchronized(this) { settling.remove(actionId) }?.invoke(delivery)
  }

  /** The JS that was sending them has gone. */
  fun abandon() {
    val left = synchronized(this) { settling.keys.toList() }
    left.forEach { settle(it, Delivery.FAILED) }
  }

  private const val TAG = "PatchHome"
}

/** Runs the app's JS to send an answer, without opening the app. */
class HomeActionService : HeadlessJsTaskService() {
  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig? =
    intent?.extras?.let { HeadlessJsTaskConfig(TASK, Arguments.fromBundle(it), LIMIT_MS, true) }

  /** Reached when every task has ended or run out of time. */
  override fun onDestroy() {
    super.onDestroy()
    HomeActions.abandon()
  }

  companion object {
    private const val TASK = "PatchHomeAction"
    /** Past the longest the JS waits for an answer, and the redraw after it. */
    private const val LIMIT_MS = 30_000L

    fun start(context: Context, action: Bundle) {
      HeadlessJsTaskService.acquireWakeLockNow(context)
      context.startService(Intent(context, HomeActionService::class.java).putExtras(action))
    }
  }
}
