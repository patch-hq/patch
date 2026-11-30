package dev.patchhq.tv

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Starts the service when the TV boots and after the app updates itself. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (Prefs(context).token != null) TvService.start(context)
    }
}
