package dev.patchhq.app

import android.content.Context
import android.content.Intent
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

/**
 * Wakes the app's JS for a call push, closed or not (spec/15 § Incoming call): the task
 * `PatchCallWake` (src/lib/callWake.ts) connects to the server, and the phone rings if a
 * host has a call ringing.
 */
class CallWakeTaskService : HeadlessJsTaskService() {
  companion object {
    private const val TASK = "PatchCallWake"
    /** The JS ends its own task; this is past the longest it takes, waiting for a ring and then for its end. */
    private const val LIMIT_MS = 70_000L

    fun start(ctx: Context) {
      // Held across the gap between the push's own wake lock and the task's.
      HeadlessJsTaskService.acquireWakeLockNow(ctx)
      ctx.startService(Intent(ctx, CallWakeTaskService::class.java))
    }
  }

  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig =
    HeadlessJsTaskConfig(TASK, Arguments.createMap(), LIMIT_MS, true)
}
