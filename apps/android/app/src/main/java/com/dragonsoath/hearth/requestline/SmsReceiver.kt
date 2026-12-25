package com.dragonsoath.hearth.requestline

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony
import android.util.Log
import kotlin.concurrent.thread

/**
 * An incoming text, while the Request line is on. This is the backup way of seeing one: the
 * messaging app's notification (ChatListener) is the first, and it also sees chat messages (RCS),
 * picture messages and group chats, which never arrive here. A text seen both ways is passed on
 * once.
 *
 * What happens to it: [Rules.shouldForward] decides, here on the
 * phone, whether it goes to the owner's Hearth; every other text is left alone and never leaves.
 * A text that goes is first written down (so it survives the network being away), then handed
 * over. This receiver never changes or hides a text: the phone's own Messages app still gets it.
 */
class SmsReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
        val store = LineStore(context)
        if (!store.on) return
        val parts = try {
            Telephony.Sms.Intents.getMessagesFromIntent(intent) ?: return
        } catch (_: Exception) {
            return
        }
        // A long text arrives in parts from the same sender: they are one text.
        val texts = parts.filterNotNull().groupBy { it.originatingAddress ?: "" }
        val config = store.config
        var any = false
        for ((from, pieces) in texts) {
            val body = pieces.joinToString("") { it.messageBody ?: "" }
            if (!Rules.shouldForward(from, body, config)) continue
            // The messaging app's notification usually gets there first (ChatListener): a text
            // it already passed on is not passed on again.
            if (!store.firstSight(from, body, System.currentTimeMillis())) continue
            val first = pieces.first()
            store.enqueue(Protocol.Incoming(from, body, "sms-${first.timestampMillis}-${body.hashCode()}"))
            any = true
        }
        if (!any) return
        RequestLineService.ensure(context)
        // And handed over right now, while Android lets this receiver use the network.
        val pending = goAsync()
        thread(isDaemon = true, name = "hearth-request-line-in") {
            try {
                val origin = store.origin
                val key = store.key
                if (origin != null && key != null) RequestLineService.flush(context, store, RelayClient(origin, key))
            } catch (e: Exception) {
                Log.w("HearthRequestLine", "A text waits for Hearth to be reachable (${e.javaClass.simpleName})")
            } finally {
                pending.finish()
            }
        }
    }
}
