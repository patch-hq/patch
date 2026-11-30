package dev.patchhq.tv

import android.app.Activity
import android.os.Bundle
import android.widget.Toast

/**
 * Pairing, over network ADB (spec/16 § TV): the setup command starts this with
 * the server's address and the TV's token, which Settings shows once.
 */
class SetupActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val server = intent.getStringExtra("server")
        val token = intent.getStringExtra("token")
        if (server.isNullOrBlank() || token.isNullOrBlank()) {
            Toast.makeText(this, "Patch TV setup needs --es server and --es token.", Toast.LENGTH_LONG).show()
            finish()
            return
        }
        Prefs(this).apply {
            this.server = server
            this.token = token
            unlockedNight = null
            unlockPending = false
        }
        TvService.start(this)
        finish()
    }
}
