package dev.patchhq.tv

import android.accessibilityservice.AccessibilityService
import android.view.KeyEvent
import android.view.accessibility.AccessibilityEvent

/**
 * Holds the bedtime lock and puts the TV on standby. While the lock is up it
 * swallows the remote's Back, Home-adjacent and Menu keys, and when another
 * window takes the screen it has the lock drawn on top again. It also performs
 * the lock-screen action, which is how an app that is not the device owner puts
 * a TV to sleep.
 */
class LockAccessibility : AccessibilityService() {
    override fun onServiceConnected() {
        instance = this
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        super.onDestroy()
    }

    override fun onUnbind(intent: android.content.Intent?): Boolean {
        if (instance === this) instance = null
        return super.onUnbind(intent)
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        if (event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED && TvService.lockShown &&
            event.packageName?.toString() != packageName
        ) {
            TvService.instance?.keepLockOnTop()
        }
    }

    override fun onInterrupt() = Unit

    override fun onKeyEvent(event: KeyEvent): Boolean {
        if (!TvService.lockShown) return false
        return when (event.keyCode) {
            KeyEvent.KEYCODE_BACK, KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_HOME, KeyEvent.KEYCODE_APP_SWITCH,
            KeyEvent.KEYCODE_TV, KeyEvent.KEYCODE_GUIDE, KeyEvent.KEYCODE_TV_INPUT, KeyEvent.KEYCODE_SETTINGS -> true
            else -> false
        }
    }

    companion object {
        @Volatile var instance: LockAccessibility? = null

        /** Put the TV in standby. Fails loudly when the service is not switched on. */
        fun standby() {
            val svc = instance ?: error("The Patch TV accessibility service is not switched on, so the TV cannot be put on standby.")
            check(svc.performGlobalAction(GLOBAL_ACTION_LOCK_SCREEN)) { "The TV refused to go to standby." }
        }
    }
}
