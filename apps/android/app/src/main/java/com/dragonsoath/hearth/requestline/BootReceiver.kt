package com.dragonsoath.hearth.requestline

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.dragonsoath.hearth.notices.Notices

/**
 * After the phone restarts, or the app is updated: the Request line carries on if it was on.
 * A phone that sits in a drawer as the request number must not need anyone to open the app.
 * Hearth's notifications carry on the same way when they were on.
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            RequestLineService.ensure(context)
            Notices.ensure(context)
        }
    }
}
