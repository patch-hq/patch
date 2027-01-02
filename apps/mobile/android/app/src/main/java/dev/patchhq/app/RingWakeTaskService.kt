package dev.patchhq.app

import android.content.Context
import android.content.Intent
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

/**
 * Wakes the app's JS for a call or timer push, closed or not (spec/15 § Incoming call,
 * spec/16 § Timers and alarms): the task `PatchRingWake` (src/lib/ringWake.ts) connects to
 * the server, and the phone rings for what the server says is ringing.
 */
class RingWakeTaskService : HeadlessJsTaskService() {
  companion object {
    private const val TASK = "PatchRingWake"
    private const val EXTRA_KIND = "kind"
    private const val EXTRA_TIMER_ID = "timerId"
    /** The JS ends its own task; this is past the longest it takes, waiting for a ring and then for its end. */
    private const val LIMIT_MS = 70_000L

    /** Wake for a push of [kind], about the timer [timerId] when it is a timer's. */
    fun start(ctx: Context, kind: String, timerId: String?) {
      // Held across the gap between the push's own wake lock and the task's.
      HeadlessJsTaskService.acquireWakeLockNow(ctx)
      ctx.startService(
        Intent(ctx, RingWakeTaskService::class.java)
          .putExtra(EXTRA_KIND, kind)
          .putExtra(EXTRA_TIMER_ID, timerId)
      )
    }
  }

  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig {
    val data = Arguments.createMap()
    intent?.getStringExtra(EXTRA_KIND)?.let { data.putString("kind", it) }
    intent?.getStringExtra(EXTRA_TIMER_ID)?.let { data.putString("timerId", it) }
    return HeadlessJsTaskConfig(TASK, data, LIMIT_MS, true)
  }
}
