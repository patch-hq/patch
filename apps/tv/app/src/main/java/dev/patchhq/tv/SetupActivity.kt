package dev.patchhq.tv

import android.app.Activity
import android.app.AlertDialog
import android.content.DialogInterface
import android.os.Build
import android.os.Bundle
import android.widget.Toast

/**
 * Pairing, over network ADB (spec/16 § TV): the setup command starts this with
 * the server's address and the TV's token, which Settings shows once. It is
 * exported so that command can reach it, which also lets any app on the TV
 * start it, so a server or token is taken only when someone agrees on the TV.
 */
class SetupActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val server = intent.getStringExtra("server")
        val token = intent.getStringExtra("token")
        if (server.isNullOrBlank() || token.isNullOrBlank()) {
            refuse("Patch TV setup needs --es server and --es token.")
            return
        }
        val device = try {
            deviceIdOf(token)
        } catch (e: Exception) {
            refuse("The token is not a device token.")
            return
        }
        val prefs = Prefs(this)
        when (val step = setupStep(prefs.server, prefs.deviceId(), server, device)) {
            SetupStep.Unchanged -> done()
            is SetupStep.Confirm ->
                if (TvService.lockShown) refuse("Enter the PIN before changing this TV's server.")
                else confirm(step) { apply(prefs, step.server, token) }
            is SetupStep.Refuse -> refuse(step.why)
        }
    }

    private fun confirm(step: SetupStep.Confirm, accepted: () -> Unit) {
        val warning = if (step.plain) {
            "\n\nThis address is not encrypted: others on the network can read what the TV sends and pose as the server."
        } else {
            ""
        }
        val dialog = AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
            .setTitle("Connect this TV to ${step.server}?")
            .setMessage("That server will control this TV and set its bedtime and PIN.$warning")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Connect") { _, _ -> accepted() }
            .setOnDismissListener { finish() }
            .create()
        // No other app may draw over the name being agreed to.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) dialog.window?.setHideOverlayWindows(true)
        // Cancel holds the focus, so a press of OK meant for something else changes nothing.
        dialog.setOnShowListener {
            dialog.getButton(DialogInterface.BUTTON_NEGATIVE).apply {
                isFocusableInTouchMode = true
                requestFocus()
            }
        }
        dialog.show()
    }

    private fun apply(prefs: Prefs, server: String, token: String) {
        prefs.server = server
        prefs.token = token
        prefs.unlockedNight = null
        prefs.unlockPending = false
        done()
    }

    private fun done() {
        TvService.start(this)
        finish()
    }

    private fun refuse(why: String) {
        Toast.makeText(this, why, Toast.LENGTH_LONG).show()
        finish()
    }
}
