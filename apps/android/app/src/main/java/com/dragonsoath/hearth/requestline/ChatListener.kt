package com.dragonsoath.hearth.requestline

import android.Manifest
import android.app.Notification
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.provider.ContactsContract
import android.provider.Settings
import android.provider.Telephony
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.text.Spanned
import android.text.style.StyleSpan
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import java.util.concurrent.ConcurrentHashMap
import kotlin.concurrent.thread

/**
 * The first way the Request line sees a message: the messaging app's own notification. Chat
 * messages (RCS), picture messages (MMS) and group chats are never handed to another app as "a
 * text arrived", so this is the only way to catch every kind of message, however it was sent.
 *
 * It reads notifications from the phone's messaging app only (its default one, or a known one),
 * never any other app's, and only while the Request line is on and the owner allowed notification
 * access for it. [Chat] decides, here on the phone, what goes to Hearth: on the owner's own
 * phone, a message from someone not on the list, or one that is not a request, never leaves it.
 * Nothing is dismissed, marked read or changed: the messaging app still shows everything.
 *
 * A reply goes back the same way when it can: the notification's own "Reply" puts it in the same
 * conversation (the same chat, the same group). When that is not there any more, the reply goes
 * as an ordinary text.
 */
class ChatListener : NotificationListenerService() {
    override fun onListenerConnected() {
        connected = true
        // What is already showing: only to learn where replies go. Nothing old is passed on
        // (Chat.toForward leaves out anything from before the line was on or from a while ago).
        try {
            for (sbn in activeNotifications ?: emptyArray()) read(sbn, passOn = false)
        } catch (_: Exception) {
            // Reading what is showing is a convenience; new notifications still arrive.
        }
    }

    override fun onListenerDisconnected() {
        connected = false
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        try {
            read(sbn, passOn = true)
        } catch (e: Exception) {
            // Only that it failed and how: never who wrote or what they said.
            Log.w(TAG, "A message notification could not be read (${e.javaClass.simpleName})")
            try {
                val store = LineStore(this)
                if (store.on && Chat.fromMessagingApp(sbn.packageName, defaultApp(this)))
                    store.saw(Saw.Entry(System.currentTimeMillis(), Saw.NO_WORDS))
            } catch (_: Exception) {
            }
        }
    }

    private fun read(sbn: StatusBarNotification, passOn: Boolean) {
        val store = LineStore(this)
        if (!store.on) return
        val now = System.currentTimeMillis()
        val n = sbn.notification ?: return
        if (!Chat.fromMessagingApp(sbn.packageName, defaultApp(this))) {
            // Another app's message (WhatsApp, Signal): never read, but said, so the owner knows
            // why a message there did not arrive. Only which app, nothing from the notification.
            if (passOn && n.category == Notification.CATEGORY_MESSAGE &&
                n.flags and Notification.FLAG_GROUP_SUMMARY == 0
            ) store.saw(Saw.Entry(now, Saw.OTHER_APP, app = appName(sbn.packageName)))
            return
        }
        val read = ChatReader.read(sbn)
        if (read == null) {
            if (passOn && n.flags and Notification.FLAG_ONGOING_EVENT == 0 &&
                n.flags and Notification.FLAG_GROUP_SUMMARY == 0
            ) store.saw(Saw.Entry(now, Saw.NOT_MESSAGE))
            return
        }
        // A stack's summary stands for the notifications under it. When the app posted it alone
        // (no notification under it is showing), it is the only place the message is: read it.
        val note = if (read.summary && !hasChildren(sbn)) read.copy(summary = false) else read
        // Where a reply to this conversation goes, kept while the app is running.
        ChatReader.replyAction(n)?.let { replies[Chat.threadOf(note)] = it }
        if (!passOn) return
        // A stack's summary only repeats its children, which are read (and listed) on their own.
        if (note.summary && note.lines.isEmpty()) return
        if (note.ongoing) return
        val config = store.config
        val contacts = contactsLookup(this)
        val review = store.withSeen { seen ->
            Chat.review(note, config, config.people, contacts, seen, now, store.since)
        }
        store.saw(Saw.Entry(now, review.outcome.reason, review.outcome.sender))
        val found = review.forward
        if (found.isEmpty()) return
        for (m in found) {
            store.enqueue(m)
            // The newest conversation with this number, for a reply that names no conversation.
            if (m.group == null && m.thread != null) latest[Rules.digits(m.from).takeLast(10)] = m.thread
        }
        RequestLineService.ensure(this)
        thread(isDaemon = true, name = "hearth-request-line-chat") {
            try {
                val origin = store.origin
                val key = store.key
                if (origin != null && key != null) RequestLineService.flush(this, store, RelayClient(origin, key))
            } catch (e: Exception) {
                Log.w(TAG, "A message waits for Hearth to be reachable (${e.javaClass.simpleName})")
            }
        }
    }

    /** Whether any notification in this one's stack is showing besides it. */
    private fun hasChildren(sbn: StatusBarNotification): Boolean = try {
        (activeNotifications ?: emptyArray()).any {
            it.key != sbn.key && it.packageName == sbn.packageName && it.groupKey == sbn.groupKey &&
                (it.notification?.flags ?: 0) and Notification.FLAG_GROUP_SUMMARY == 0
        }
    } catch (_: Exception) {
        true
    }

    private fun appName(pkg: String): String = try {
        packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString()
    } catch (_: Exception) {
        pkg
    }

    companion object {
        private const val TAG = "HearthRequestLine"

        /** Android has this listener running right now. */
        @Volatile
        var connected = false
            private set

        /** "Reply" on each conversation's notification, by conversation. */
        private val replies = ConcurrentHashMap<String, Notification.Action>()

        /** The newest one-to-one conversation with each number (its last ten digits). */
        private val latest = ConcurrentHashMap<String, String>()

        private fun defaultApp(context: Context): String? =
            try { Telephony.Sms.getDefaultSmsPackage(context) } catch (_: Exception) { null }

        /**
         * Asks Android to start the notification reader again when it is allowed but not
         * running. Android sometimes leaves it stopped after the app is updated, and then
         * messages are missed with no sign of it.
         */
        fun wake(context: Context) {
            if (connected || !allowed(context)) return
            try {
                requestRebind(ComponentName(context, ChatListener::class.java))
            } catch (e: Exception) {
                Log.w(TAG, "The notification reader could not be restarted (${e.javaClass.simpleName})")
            }
        }

        /** Whether the owner allowed Hearth to read notifications (Android's own setting). */
        fun allowed(context: Context): Boolean {
            val mine = ComponentName(context, ChatListener::class.java)
            val on = Settings.Secure.getString(context.contentResolver, "enabled_notification_listeners") ?: ""
            return on.split(":").any { ComponentName.unflattenFromString(it) == mine }
        }

        /** Android's page where the owner allows it (the app's own row on newer versions). */
        fun settingsIntent(context: Context): Intent =
            if (android.os.Build.VERSION.SDK_INT >= 30)
                Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS).putExtra(
                    Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME,
                    ComponentName(context, ChatListener::class.java).flattenToString(),
                )
            else Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)

        /**
         * Sends a picture into the conversation with the messaging app's own Reply, when that app
         * takes pictures there (its Reply lists the picture's type). True when the app took it.
         * The picture is offered to that app only, for this one send.
         */
        fun replyPicture(context: Context, thread: String?, number: String, picture: android.net.Uri, type: String): Boolean {
            val where = thread?.takeIf { replies.containsKey(it) }
                ?: latest[Rules.digits(number).takeLast(10)]
                ?: return false
            val action = replies[where] ?: return false
            val input = action.remoteInputs?.firstOrNull { r ->
                r.allowedDataTypes?.any { it == type || it == "image/*" || it == "*/*" } == true
            } ?: return false
            return try {
                val pkg = action.actionIntent.creatorPackage
                if (pkg != null) context.grantUriPermission(pkg, picture, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                val fill = Intent().addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                RemoteInput.addDataResultToIntent(input, fill, mapOf(type to picture))
                action.actionIntent.send(context, 0, fill)
                true
            } catch (e: Exception) {
                Log.w(TAG, "The messaging app's Reply took no picture (${e.javaClass.simpleName})")
                false
            }
        }

        /**
         * Sends [words] with the messaging app's own Reply, into the conversation the request
         * came from ([thread]), or the newest one-to-one conversation with [number]. True when
         * the app took it; false when there is no Reply to use any more (the caller then sends an
         * ordinary text).
         */
        fun reply(context: Context, thread: String?, number: String, words: String): Boolean {
            val where = thread?.takeIf { replies.containsKey(it) }
                ?: latest[Rules.digits(number).takeLast(10)]
                ?: return false
            val action = replies[where] ?: return false
            val inputs = action.remoteInputs ?: return false
            val free = inputs.firstOrNull { it.allowFreeFormInput } ?: return false
            return try {
                val fill = Intent()
                val results = Bundle().apply { putCharSequence(free.resultKey, words) }
                RemoteInput.addResultsToIntent(arrayOf(free), fill, results)
                action.actionIntent.send(context, 0, fill)
                true
            } catch (_: PendingIntent.CanceledException) {
                replies.remove(where)
                false
            } catch (e: Exception) {
                Log.w(TAG, "The messaging app's Reply could not be used (${e.javaClass.simpleName})")
                false
            }
        }

        /**
         * A contact's numbers by the name the messaging app shows, when the owner allowed
         * reading contacts; nothing otherwise. Used only to put a number to a sender, on the phone.
         */
        fun contactsLookup(context: Context): (String) -> List<String> = { name ->
            if (ContextCompat.checkSelfPermission(context, Manifest.permission.READ_CONTACTS) !=
                PackageManager.PERMISSION_GRANTED
            ) emptyList()
            else if (name.startsWith("content://")) numbersAt(context, name)
            else {
                val out = ArrayList<String>()
                context.contentResolver.query(
                    ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
                    arrayOf(ContactsContract.CommonDataKinds.Phone.NUMBER),
                    "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} = ? COLLATE NOCASE",
                    arrayOf(name),
                    null,
                )?.use { c ->
                    while (c.moveToNext() && out.size < 8) c.getString(0)?.let { out.add(it) }
                }
                out
            }
        }

        /** The numbers of the contact a messaging app linked to ("content://com.android.contacts/..."). */
        private fun numbersAt(context: Context, link: String): List<String> {
            val uri = android.net.Uri.parse(link)
            if (uri.authority != ContactsContract.AUTHORITY) return emptyList()
            val id = context.contentResolver.query(
                uri, arrayOf(ContactsContract.Contacts._ID), null, null, null,
            )?.use { c -> if (c.moveToFirst()) c.getLong(0) else null } ?: return emptyList()
            val out = ArrayList<String>()
            context.contentResolver.query(
                ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
                arrayOf(ContactsContract.CommonDataKinds.Phone.NUMBER),
                "${ContactsContract.CommonDataKinds.Phone.CONTACT_ID} = ?",
                arrayOf(id.toString()),
                null,
            )?.use { c ->
                while (c.moveToNext() && out.size < 8) c.getString(0)?.let { out.add(it) }
            }
            return out
        }
    }
}

/**
 * Copies what a messaging notification says into [Chat.Note]. The only part of the chat path that
 * touches Android's notification classes, so it holds no decisions: [Chat] makes them all.
 */
object ChatReader {
    /** Notification.EXTRA_IS_GROUP_CONVERSATION, by its value (the name is newer than Android 8). */
    private const val EXTRA_IS_GROUP = "android.isGroupConversation"

    fun read(sbn: StatusBarNotification): Chat.Note? {
        val n = sbn.notification ?: return null
        val extras = n.extras ?: return null
        // Some messaging apps leave out the "message" category: a notification that lists
        // messages, or that offers a typed Reply, is a message all the same.
        val isMessage = n.category == Notification.CATEGORY_MESSAGE ||
            extras.containsKey(Notification.EXTRA_MESSAGES) ||
            extras.containsKey(Notification.EXTRA_TEXT_LINES) ||
            replyAction(n) != null
        if (!isMessage) return null
        val style = try {
            NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n)
        } catch (_: Exception) {
            null
        }
        val me = style?.user?.name?.toString()
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()
        val group = style?.isGroupConversation ?: extras.getBoolean(EXTRA_IS_GROUP, false)
        val messages = style?.messages.orEmpty().map { m ->
            val who = m.person
            Chat.Line(
                sender = Chat.senderOf(
                    hasPerson = who != null,
                    name = who?.name?.toString(),
                    me = me,
                    isGroup = group,
                    conversationTitle = style?.conversationTitle?.toString(),
                    title = title,
                ),
                text = m.text?.toString().orEmpty(),
                time = m.timestamp,
                senderUri = who?.uri,
            )
        }
        val lines = (extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES) ?: emptyArray())
            .mapNotNull(::line)
        return Chat.Note(
            pkg = sbn.packageName,
            key = sbn.key,
            conversation = n.shortcutId,
            messages = messages,
            groupTitle = style?.conversationTitle?.toString()
                ?: extras.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE)?.toString(),
            isGroup = group,
            title = title,
            text = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
                ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString(),
            lines = lines,
            time = if (n.`when` > 0) n.`when` else sbn.postTime,
            summary = n.flags and Notification.FLAG_GROUP_SUMMARY != 0,
            ongoing = n.flags and Notification.FLAG_ONGOING_EVENT != 0,
            canReply = replyAction(n) != null,
        )
    }

    /** One folded line. Apps mark the sender in bold at the start; otherwise "Name: words". */
    private fun line(raw: CharSequence): Chat.Line? {
        if (raw is Spanned) {
            val bold = raw.getSpans(0, raw.length, StyleSpan::class.java)
                .filter { raw.getSpanStart(it) == 0 }
                .maxOfOrNull { raw.getSpanEnd(it) }
            if (bold != null && bold in 1 until raw.length) {
                val sender = raw.subSequence(0, bold).toString().trim().trimEnd(':')
                val text = raw.subSequence(bold, raw.length).toString().trim().trimStart(':').trim()
                if (sender.isNotEmpty() && text.isNotEmpty()) return Chat.Line(sender, text)
            }
        }
        return Chat.splitLine(raw.toString())
    }

    /** The notification's own "Reply": the action that takes typed words. */
    fun replyAction(n: Notification): Notification.Action? =
        n.actions?.firstOrNull { a -> a.remoteInputs?.any { it.allowFreeFormInput } == true }
}
