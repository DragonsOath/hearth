package com.dragonsoath.hearth

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.app.UiModeManager
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.res.Configuration
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceError
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.dragonsoath.hearth.notices.NoticeProtocol
import com.dragonsoath.hearth.notices.NoticeStore
import com.dragonsoath.hearth.notices.Notices
import com.dragonsoath.hearth.requestline.Approvals
import com.dragonsoath.hearth.requestline.ChatListener
import com.dragonsoath.hearth.requestline.LineStore
import com.dragonsoath.hearth.requestline.Protocol
import com.dragonsoath.hearth.requestline.RequestLineService
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import org.json.JSONObject
import kotlin.concurrent.thread
import org.json.JSONArray

/**
 * Hearth for Android: your Hearth, full screen, on a phone or tablet. The first time, it asks
 * for the QR code from Add a device (Settings, PCs and devices) and signs in with it; after that
 * it opens straight to your Hearth. It runs nothing itself: everything happens on your PCs.
 */
class MainActivity : ComponentActivity() {
    private val prefs by lazy { getSharedPreferences("hearth", MODE_PRIVATE) }
    private var web: WebView? = null

    /** A decision from a notification's Approve or Decline, waiting for the page to take it. */
    @Volatile private var decision: String? = null

    /** Where the page is loaded from right now (see pageBase), for opening a notification's page. */
    private var base: String? = null

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        // A notification from Hearth was tapped: the page it is about opens.
        Notices.take(this, intent)?.let { path ->
            val at = base
            if (at != null) web?.loadUrl(at + path)
            return
        }
        val d = Approvals.take(this, intent) ?: return
        decision = d
        // The page is open already: it takes the decision now.
        web?.evaluateJavascript("window.dispatchEvent(new Event('hearth-decision'))", null)
    }
    private var forwarder: Forwarder? = null
    private var filePick: ValueCallback<Array<Uri>>? = null
    private var micAsk: PermissionRequest? = null

    private val scan = registerForActivityResult(ScanContract()) { result ->
        val text = result.contents ?: return@registerForActivityResult
        val pair = Addresses.parsePairLink(text)
        if (pair == null) {
            showConnect("That QR code is not from Hearth. Open Add a device on your Hearth and scan its code.")
        } else {
            connect(pair.origin, pair.code, pair.others)
        }
    }

    private val micPermission =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            val ask = micAsk ?: return@registerForActivityResult
            micAsk = null
            if (granted) ask.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) else ask.deny()
        }

    /** The Request line's key, between "Use this phone" and the answer to the permission ask. */
    private var lineKey: String? = null

    private val textPermissions =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { _ ->
            val key = lineKey
            lineKey = null
            if (key == null) return@registerForActivityResult
            if (canText()) {
                LineStore(this).start(key)
                RequestLineService.ensure(this)
                Toast.makeText(this, "Request line is on.", Toast.LENGTH_LONG).show()
                // Most messages today are chat messages, which only show up as notifications.
                if (!ChatListener.allowed(this)) askForChatMessages()
                // Chat messages were allowed before: contacts are still needed to know who wrote.
                else if (!canReadContacts()) explainContacts()
            } else {
                Toast.makeText(
                    this,
                    "Without those two permissions this phone can't be the Request line. Nothing was turned on.",
                    Toast.LENGTH_LONG,
                ).show()
            }
        }

    private val contactsPermission =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            prefs.edit().putBoolean("contactsAsked", true).apply()
            Toast.makeText(
                this,
                if (granted) "Hearth can now match a contact's name to their number."
                else "Without contacts, only people whose name on your Hearth list matches the name in your messaging app are recognized.",
                Toast.LENGTH_LONG,
            ).show()
        }

    /** Says why contacts help, then asks. */
    private fun explainContacts() {
        AlertDialog.Builder(this)
            .setTitle("Match names to numbers?")
            .setMessage(
                "Your messaging app's notifications show a contact's name, like \"Mom\", not " +
                    "their number. To know a message is from someone on your Hearth list, Hearth " +
                    "looks that name up in your contacts.\n\n" +
                    "Contacts are read only on this phone, only for that, and never leave it. " +
                    "Without them, only people whose name on your Hearth list matches the name in " +
                    "your messaging app exactly are recognized.",
            )
            .setNegativeButton("Not now", null)
            .setPositiveButton("Allow contacts") { _, _ -> askForContacts() }
            .show()
    }

    /**
     * Asks to read contacts, to put a number to the name a message notification shows. Once
     * Android stops showing its question (asked and refused before), opens the app's own page
     * in Android's settings instead, where Contacts can be allowed.
     */
    private fun askForContacts() {
        if (canReadContacts()) {
            Toast.makeText(this, "Hearth can already match a contact's name to their number.", Toast.LENGTH_LONG).show()
            return
        }
        val refusedForGood = prefs.getBoolean("contactsAsked", false) &&
            !shouldShowRequestPermissionRationale(Manifest.permission.READ_CONTACTS)
        if (!refusedForGood) {
            contactsPermission.launch(Manifest.permission.READ_CONTACTS)
            return
        }
        Toast.makeText(this, "Tap Permissions, then Contacts, then Allow.", Toast.LENGTH_LONG).show()
        try {
            startActivity(
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, android.net.Uri.fromParts("package", packageName, null)),
            )
        } catch (_: Exception) {
            Toast.makeText(this, "Open Settings, Apps, Hearth, Permissions, Contacts, and choose Allow.", Toast.LENGTH_LONG).show()
        }
    }

    /** Android's answer to "may Hearth show notifications?": the page reads it and carries on. */
    private val noticePermission =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            NoticeStore(this).asked = true
            if (!granted) {
                Toast.makeText(
                    this,
                    "Notifications stay off. You can allow them any time in Android's settings.",
                    Toast.LENGTH_LONG,
                ).show()
            }
            tellPageAboutNotices()
        }

    /** The page reads the notifications' status again (Hearth: Notifications, This phone). */
    private fun tellPageAboutNotices() {
        web?.evaluateJavascript("window.dispatchEvent(new Event('hearth-notices'))", null)
    }

    /** Android's own notification settings for Hearth: every category, with its switch and sound. */
    private fun openNoticeSettings() {
        awaitingNoticeSettings = true
        try {
            startActivity(
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, packageName),
            )
        } catch (_: Exception) {
            Toast.makeText(this, "Open Settings, Apps, Hearth, then Notifications.", Toast.LENGTH_LONG).show()
        }
    }

    /**
     * Says in one plain line why Android is about to ask, then asks. Once Android stops showing
     * its question (refused before), or on a phone where it never asks, its own notification
     * settings for Hearth open instead, where they can be allowed.
     */
    private fun askForNotifications() {
        if (Notices.permission(this) == "granted") {
            tellPageAboutNotices()
            return
        }
        val canAsk = Build.VERSION.SDK_INT >= 33 &&
            (!NoticeStore(this).asked || shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS))
        AlertDialog.Builder(this)
            .setTitle("Let Hearth notify you?")
            .setMessage(
                if (canAsk)
                    "Android will ask to let Hearth show notifications. That is how you hear, on this " +
                        "phone, when something is down, needs you, or is done."
                else
                    "Android is not letting Hearth show notifications. Next, turn on \"Allow " +
                        "notifications\" for Hearth, then come back here.",
            )
            .setNegativeButton("Not now") { _, _ -> tellPageAboutNotices() }
            .setOnCancelListener { tellPageAboutNotices() }
            .setPositiveButton(if (canAsk) "Continue" else "Open the setting") { _, _ ->
                if (canAsk) noticePermission.launch(Manifest.permission.POST_NOTIFICATIONS)
                else openNoticeSettings()
            }
            .show()
    }

    private val pickFiles =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
            filePick?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(r.resultCode, r.data))
            filePick = null
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Test builds can be inspected from a computer (chrome://inspect); release builds can't.
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)
        window.statusBarColor = BG
        window.navigationBarColor = BG
        // Android 15 draws every app under the status bar and the buttons along the bottom, so
        // Hearth's header sat under the clock (owner 12-27: "the top header is blocking the view").
        // Every screen goes inside the space they leave, and above the keyboard when it is open.
        findViewById<ViewGroup>(android.R.id.content).let { root ->
            root.setBackgroundColor(BG)
            ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
                val bars = insets.getInsets(
                    WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
                )
                val keys = insets.getInsets(WindowInsetsCompat.Type.ime())
                v.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, keys.bottom))
                WindowInsetsCompat.CONSUMED
            }
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val w = web
                if (w != null && w.canGoBack()) w.goBack() else finish()
            }
        })
        // Opened from one of Hearth's notifications: the page it is about opens first.
        val open = Notices.take(this, intent)
        // Opened from a "waiting for you" notification: the page records the decision.
        decision = Approvals.take(this, intent)
        // The Request line carries on if it was on (it also starts itself after a restart).
        RequestLineService.ensure(this)
        // So do Hearth's notifications.
        Notices.ensure(this)
        val saved = prefs.getString("hearth", null)
        // A TV opens Hearth's TV screens, which sign the TV in themselves (a code you approve on
        // your phone), so the first time it only needs your Hearth's address.
        if (saved != null) openHearth(saved, open ?: startPath()) else showConnect(null)
    }

    override fun onDestroy() {
        forwarder?.stop()
        web?.destroy()
        super.onDestroy()
    }

    /* ---------- connecting the first time ---------- */

    /**
     * The connect screen. With a Hearth already saved it is "change the address": the saved one
     * is filled in, nothing is forgotten, and Back to Hearth returns to it.
     */
    private fun showConnect(problem: String?) {
        val current = prefs.getString("hearth", null)
        web?.destroy()
        web = null
        base = null
        val pad = dp(24)
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, dp(56), pad, pad)
            setBackgroundColor(BG)
        }
        fun text(s: String, size: Float, color: Int, top: Int = 0) = TextView(this).apply {
            text = s
            textSize = size
            setTextColor(color)
            setPadding(0, top, 0, 0)
        }
        col.addView(text("Hearth", 34f, GOLD))
        col.addView(text("Connect to your Hearth", 20f, INK, dp(8)))
        if (isTv()) {
            // No camera to scan with and no code to type: the TV screens show a code to approve.
            col.addView(
                text(
                    "Type your Hearth's address once. Then this TV shows a code: approve it on your phone.",
                    15f, MUTED, dp(12),
                ),
            )
            if (problem != null) col.addView(text(problem, 14f, BAD, dp(12)))
            val address = field("Your Hearth's address, like http://192.168.1.10:7600")
            if (current != null) address.setText(current)
            col.addView(address)
            col.addView(button("Connect", primary = true) {
                val origin = Addresses.origin(address.text.toString())
                if (origin == null) showConnect("Type your Hearth's address.")
                else {
                    prefs.edit().putString("hearth", origin).apply()
                    openHearth(origin, startPath())
                }
            }.also { it.layoutParams = margins(top = dp(12)) })
            setContentView(ScrollView(this).apply {
                setBackgroundColor(BG)
                addView(col)
            })
            address.requestFocus()
            return
        }
        col.addView(
            text(
                "On your Hearth, open Settings, then PCs and devices, then Add a device. Scan the QR code it shows.",
                15f, MUTED, dp(12),
            ),
        )
        if (problem != null) col.addView(text(problem, 14f, BAD, dp(12)))
        col.addView(button("Scan the QR code", primary = true) {
            scan.launch(
                ScanOptions()
                    .setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                    .setPrompt("Scan the QR code from Add a device")
                    .setBeepEnabled(false)
                    .setOrientationLocked(false),
            )
        }.also { it.layoutParams = margins(top = dp(24)) })
        col.addView(text("Or type them in", 15f, MUTED, dp(28)))
        val address = field("Your Hearth's address, like http://192.168.1.10:7600")
        if (current != null) address.setText(current)
        val code = field(
            if (current != null) "Code from Add a device (leave empty to just change the address)"
            else "Code, like ABCD-EFGH",
        ).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS
        }
        col.addView(address)
        col.addView(code)
        col.addView(
            text(
                "Use your Hearth's home address (like http://192.168.1.10:7600) or its Tailscale " +
                    "address. Signing a device in with a code, and the Request line, do not work " +
                    "through an internet address.",
                13f, MUTED, dp(8),
            ),
        )
        col.addView(button("Connect", primary = false) {
            val origin = Addresses.origin(address.text.toString())
            when {
                origin == null -> showConnect("Type your Hearth's address.")
                // Only the address changes: nothing is forgotten, and Hearth asks you to sign in there.
                current != null && code.text.isBlank() -> {
                    prefs.edit().putString("hearth", origin).apply()
                    openHearth(origin, startPath())
                }
                code.text.isBlank() -> showConnect("Type both your Hearth's address and the code.")
                else -> connect(origin, code.text.toString().trim(), emptyList())
            }
        }.also { it.layoutParams = margins(top = dp(12)) })
        val homes = Addresses.split(prefs.getString("homes", null))
        if (current != null && homes.any { it != current }) {
            col.addView(button("Use the home address instead", primary = false) {
                useHome(null)
            }.also { it.layoutParams = margins(top = dp(12)) })
        }
        if (current != null) {
            col.addView(button("Back to Hearth", primary = false) {
                openHearth(current, startPath())
            }.also { it.layoutParams = margins(top = dp(12)) })
        }
        setContentView(ScrollView(this).apply {
            setBackgroundColor(BG)
            addView(col)
        })
    }


    /** A TV (Android TV, Google TV): driven with a remote, opens the TV screens. */
    private fun isTv(): Boolean =
        (getSystemService(UI_MODE_SERVICE) as UiModeManager).currentModeType ==
            Configuration.UI_MODE_TYPE_TELEVISION

    private fun startPath() = if (isTv()) "/tv" else "/"

    /** Whether a Hearth answers at an address right now (its public "am I up" page). */
    private fun answers(origin: String): Boolean {
        val c = java.net.URL(origin.trimEnd('/') + "/api/health").openConnection() as java.net.HttpURLConnection
        return try {
            c.connectTimeout = 2500
            c.readTimeout = 2500
            c.instanceFollowRedirects = false
            c.responseCode == 200
        } finally {
            c.disconnect()
        }
    }

    /**
     * Signs this device in with a code. A device can only be signed in at home or over Tailscale,
     * so of the addresses the QR code gave, the first home or Tailscale one that answers is used
     * (the home network first), whatever address the code was shown at. The others are kept, for
     * "Use the home address instead" later.
     */
    private fun connect(origin: String, code: String, others: List<String>) {
        val all = Addresses.inOrder(listOf(origin) + others)
        val homes = Addresses.homeOnes(all)
        if (homes.isNotEmpty()) prefs.edit().putString("homes", Addresses.join(homes)).apply()
        fun open(at: String) {
            prefs.edit().putString("hearth", at).apply()
            openHearth(at, "/pair?code=" + Uri.encode(code))
        }
        // Nothing to choose between: open it as given.
        if (homes.isEmpty() || (homes.size == 1 && homes[0] == origin)) return open(origin)
        Toast.makeText(this, "Finding your Hearth…", Toast.LENGTH_SHORT).show()
        thread(isDaemon = true, name = "hearth-find") {
            val found = Addresses.firstReachable(homes, ::answers)
            runOnUiThread {
                if (found != null) open(found)
                else if (Addresses.kind(origin) != "internet") open(origin)
                else showConnect(
                    "Your Hearth did not answer at its home address. Connect this device to your " +
                        "home Wi-Fi, or turn Tailscale on, then scan the code again.",
                )
            }
        }
    }

    /**
     * "Use the home address instead": moves this app from an internet address to the first home
     * or Tailscale address that answers, without forgetting anything. With [code] (made by the
     * page the owner is signed in on) the device is signed in there straight away; without one,
     * Hearth asks for the sign-in at the new address.
     */
    private fun useHome(code: String?) {
        val homes = Addresses.split(prefs.getString("homes", null))
        if (homes.isEmpty()) {
            showConnect("This app does not know your Hearth's home address yet. Type it below.")
            return
        }
        Toast.makeText(this, "Finding your Hearth at home…", Toast.LENGTH_SHORT).show()
        thread(isDaemon = true, name = "hearth-find") {
            val found = Addresses.firstReachable(homes, ::answers)
            runOnUiThread {
                if (found == null) {
                    Toast.makeText(
                        this,
                        "Your Hearth did not answer at its home address. Connect to your home Wi-Fi, or turn Tailscale on, then try again.",
                        Toast.LENGTH_LONG,
                    ).show()
                } else {
                    prefs.edit().putString("hearth", found).apply()
                    openHearth(found, if (code.isNullOrBlank()) startPath() else "/pair?code=" + Uri.encode(code))
                }
            }
        }
    }

    /* ---------- your Hearth ---------- */

    @SuppressLint("SetJavaScriptEnabled")
    private fun openHearth(origin: String, path: String) {
        val base = pageBase(origin)
        this.base = base
        val w = WebView(this)
        web = w
        w.setBackgroundColor(BG)
        w.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            userAgentString = "$userAgentString HearthApp/${BuildConfig.VERSION_NAME}"
        }
        CookieManager.getInstance().setAcceptCookie(true)
        w.addJavascriptInterface(Bridge(), "HearthApp")
        w.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
                val url = req.url
                // Your Hearth stays in the app; anything else (a system's own page) opens outside.
                if (url.toString().startsWith(base)) return false
                // Play on a TV is a player's own link (plezy://play?...), handed to that app.
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, url))
                } catch (_: ActivityNotFoundException) {
                    Toast.makeText(
                        this@MainActivity,
                        "No app here opens that. Install the player, or choose another in Settings, Players.",
                        Toast.LENGTH_LONG,
                    ).show()
                }
                return true
            }

            override fun onPageFinished(view: WebView, url: String) {
                CookieManager.getInstance().flush()
            }

            // Hearth did not answer at the saved address (it changed, or the phone is away from
            // home): the connect screen, with the address filled in to change. Nothing is cleared.
            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (!request.isForMainFrame || web !== view) return
                runOnUiThread {
                    showConnect("Hearth did not answer at $origin. Check the address, or that this device is on your home network or Tailscale.")
                }
            }
        }
        w.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    if (!request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) {
                        request.deny()
                    } else if (ContextCompat.checkSelfPermission(
                            this@MainActivity, Manifest.permission.RECORD_AUDIO,
                        ) == PackageManager.PERMISSION_GRANTED
                    ) {
                        request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
                    } else {
                        micAsk = request
                        micPermission.launch(Manifest.permission.RECORD_AUDIO)
                    }
                }
            }

            override fun onShowFileChooser(
                view: WebView,
                callback: ValueCallback<Array<Uri>>,
                params: FileChooserParams,
            ): Boolean {
                filePick?.onReceiveValue(null)
                filePick = callback
                return try {
                    pickFiles.launch(params.createIntent())
                    true
                } catch (_: Exception) {
                    filePick = null
                    false
                }
            }
        }
        w.layoutParams = ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT,
        )
        setContentView(w)
        w.loadUrl(base + path)
    }

    /**
     * Where the page is opened: a secure (https) Hearth directly; a home-network one through this
     * device's own address, so the microphone works (see Forwarder).
     */
    private fun pageBase(origin: String): String {
        val u = Uri.parse(origin)
        if (u.scheme == "https") return origin
        forwarder?.stop()
        val f = Forwarder(u.host ?: "127.0.0.1", if (u.port > 0) u.port else 80)
        forwarder = f
        return "http://127.0.0.1:${f.start()}"
    }

    /** What the page can ask of the app (Settings, PCs and devices: Disconnect this app). */
    inner class Bridge {
        @JavascriptInterface
        fun disconnect() {
            runOnUiThread {
                // The Request line belongs to this Hearth: it stops with the sign-in.
                RequestLineService.stop(this@MainActivity)
                // So do its notifications: the phone's key and id are forgotten.
                Notices.stop(this@MainActivity)
                NoticeStore(this@MainActivity).forget()
                prefs.edit().clear().apply()
                CookieManager.getInstance().removeAllCookies(null)
                WebStorage.getInstance().deleteAllData()
                forwarder?.stop()
                forwarder = null
                showConnect(null)
            }
        }

        @JavascriptInterface
        fun version(): String = BuildConfig.VERSION_NAME

        /**
         * The decision a notification's Approve or Decline asked for ({"id", "do"}), once; empty
         * when there is none. The page records it with the owner's own sign-in.
         */
        @JavascriptInterface
        fun takeDecision(): String {
            val d = decision ?: ""
            decision = null
            return d
        }

        /** Updates this app to the version at [url] (Hearth's own release only, see AppUpdate). */
        @JavascriptInterface
        fun updateApp(url: String) {
            runOnUiThread { AppUpdate.start(this@MainActivity, url) }
        }

        /** Your Hearth's real address (the page itself is opened through 127.0.0.1, see Forwarder). */
        @JavascriptInterface
        fun address(): String = prefs.getString("hearth", null) ?: ""

        /** Whether that address is "home", "tailscale" or "internet". */
        @JavascriptInterface
        fun addressKind(): String = Addresses.kind(prefs.getString("hearth", null) ?: "")

        /** The home and Tailscale addresses this app knows for its Hearth, as a JSON list. */
        @JavascriptInterface
        fun homeAddresses(): String =
            JSONArray(Addresses.split(prefs.getString("homes", null))).toString()

        /**
         * The page (signed in) tells the app its Hearth's home and Tailscale addresses, so the
         * app can switch to one later. Internet addresses are not kept.
         */
        @JavascriptInterface
        fun rememberHomes(json: String) {
            val list = try {
                val a = JSONArray(json)
                (0 until a.length()).map { a.optString(it) }
            } catch (_: Exception) {
                emptyList()
            }
            val homes = Addresses.homeOnes(list)
            if (homes.isNotEmpty()) prefs.edit().putString("homes", Addresses.join(homes)).apply()
        }

        /**
         * "Use the home address instead": switches to the first home or Tailscale address that
         * answers. [code] is a one-time code from Add a device (empty: sign in there yourself).
         */
        @JavascriptInterface
        fun useHome(code: String) {
            runOnUiThread { this@MainActivity.useHome(code.trim().ifEmpty { null }) }
        }

        /** Change this app's Hearth address, without forgetting the sign-in or the Request line. */
        @JavascriptInterface
        fun changeAddress() {
            runOnUiThread { showConnect(null) }
        }

        /* ---------- Hearth's notifications (Hearth: Notifications, This phone) ---------- */

        /**
         * Whether this device can show notifications, whether they are on, this phone's id in
         * Hearth, what Android says about its permission, and which categories are switched off
         * in Android's own settings. Never the key.
         */
        @JavascriptInterface
        fun noticesStatus(): String = Notices.status(this@MainActivity, supported = !isTv())

        /**
         * "Turn on": says why in one line, then asks Android for its notification permission.
         * The page hears the answer ('hearth-notices') and only then has Hearth make this phone's
         * key, so a refusal leaves nothing behind.
         */
        @JavascriptInterface
        fun noticesAsk() {
            runOnUiThread { askForNotifications() }
        }

        /**
         * Turns notifications on with the key and id Hearth made for this phone. Anything that is
         * not one of Hearth's is ignored, and so is a key when Android has not allowed
         * notifications.
         */
        @JavascriptInterface
        fun noticesStart(key: String, id: String) {
            if (!NoticeProtocol.validKey(key) || !NoticeProtocol.validId(id)) return
            runOnUiThread {
                if (Notices.permission(this@MainActivity) == "granted") {
                    Notices.start(this@MainActivity, key, id)
                    Toast.makeText(this@MainActivity, "Notifications are on.", Toast.LENGTH_LONG).show()
                }
                tellPageAboutNotices()
            }
        }

        @JavascriptInterface
        fun noticesStop() {
            runOnUiThread {
                Notices.stop(this@MainActivity)
                tellPageAboutNotices()
            }
        }

        /** Opens Android's notification settings for Hearth (its Notification categories). */
        @JavascriptInterface
        fun noticesSettings() {
            runOnUiThread { openNoticeSettings() }
        }

        /* ---------- The Request line (Hearth: Settings, Request line) ---------- */

        /** Whether this phone can text, whether the Request line is on, and the phone's name. */
        @JavascriptInterface
        fun requestLineStatus(): String = JSONObject()
            .put("supported", packageManager.hasSystemFeature(PackageManager.FEATURE_TELEPHONY) && !isTv())
            .put("on", LineStore(this@MainActivity).on)
            .put("permission", canText())
            // How messages are read: "chat" (the messaging app's notifications: chat messages,
            // picture messages and group chats too) and "sms" (plain texts, the backup).
            .put("chat", ChatListener.allowed(this@MainActivity))
            .put("sms", canText())
            .put("contacts", canReadContacts())
            // Android has Hearth's notification reader running (allowed is not always running).
            .put("listening", ChatListener.connected)
            .put("phone", listOf(Build.MANUFACTURER, Build.MODEL).filter { it.isNotBlank() }
                .joinToString(" ").replaceFirstChar { it.uppercase() }.take(60))
            .toString()

        /**
         * "Use this phone": says in the phone's own words what will happen and asks first, then
         * asks Android for the two text permissions. Nothing is turned on, and the key is not
         * kept, unless both answers are yes. A key that is not one of Hearth's is ignored.
         */
        @JavascriptInterface
        fun requestLineStart(key: String) {
            if (!Protocol.validKey(key)) return
            runOnUiThread { askToStartLine(key) }
        }

        @JavascriptInterface
        fun requestLineStop() {
            runOnUiThread { RequestLineService.stop(this@MainActivity) }
        }

        /** "Turn on chat messages": explains, then opens Android's notification access page. */
        @JavascriptInterface
        fun requestLineChat() {
            runOnUiThread { askForChatMessages() }
        }

        /** Lets Hearth match a contact's name to their number (asked only from the page). */
        @JavascriptInterface
        fun requestLineContacts() {
            runOnUiThread { askForContacts() }
        }
    }

    /* ---------- the Request line ---------- */

    private fun canText(): Boolean =
        listOf(Manifest.permission.RECEIVE_SMS, Manifest.permission.SEND_SMS).all {
            ContextCompat.checkSelfPermission(this, it) == PackageManager.PERMISSION_GRANTED
        }

    private fun canReadContacts(): Boolean =
        ContextCompat.checkSelfPermission(this, Manifest.permission.READ_CONTACTS) ==
            PackageManager.PERMISSION_GRANTED

    /**
     * Chat messages (RCS), picture messages and group chats never reach an app as "a text
     * arrived": Android shows them to another app only as the messaging app's notification. This
     * says so in plain words, then opens Android's own page where the owner allows it.
     */
    private fun askForChatMessages() {
        AlertDialog.Builder(this)
            .setTitle("Catch chat messages too?")
            .setMessage(
                "Most texts today are chat messages (your messaging app shows \"RCS\" or \"Chat\"). " +
                    "Android does not hand those, picture messages or group chats to other apps as " +
                    "texts. The only way to catch them is to let Hearth read notifications.\n\n" +
                    "Hearth looks only at notifications from your messaging app, and only for " +
                    "people's requests. On your own phone, a message from someone not on your list, " +
                    "or one that is not a request, never leaves this phone. Nothing is dismissed or " +
                    "marked as read.\n\n" +
                    "Next: find Hearth in the list and turn it on. If Android says the setting is " +
                    "restricted, open Settings, Apps, Hearth, the menu (three dots), Allow restricted " +
                    "settings, then come back here.\n\n" +
                    "Afterwards Hearth asks to read your contacts, only to match a name in a " +
                    "notification to that person's number. Contacts never leave this phone.",
            )
            .setNegativeButton("Not now", null)
            .setPositiveButton("Open the setting") { _, _ ->
                try {
                    startActivity(ChatListener.settingsIntent(this))
                } catch (_: Exception) {
                    try {
                        startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
                    } catch (_: Exception) {
                        Toast.makeText(
                            this,
                            "Open Settings, Notifications, Notification access, and turn Hearth on.",
                            Toast.LENGTH_LONG,
                        ).show()
                    }
                }
                awaitingChatAccess = true
            }
            .show()
    }

    /** Back from Android's notification access page: contacts are asked for once it is on. */
    private var awaitingChatAccess = false

    /** Back from Android's notification settings for Hearth: the page reads what changed there. */
    private var awaitingNoticeSettings = false

    override fun onResume() {
        super.onResume()
        // Back from allowing "Install unknown apps": the update carries on by itself.
        AppUpdate.resume(this)
        if (awaitingNoticeSettings) {
            awaitingNoticeSettings = false
            tellPageAboutNotices()
        }
        if (!awaitingChatAccess) return
        awaitingChatAccess = false
        if (ChatListener.allowed(this)) {
            Toast.makeText(this, "Chat messages are on.", Toast.LENGTH_LONG).show()
            if (!canReadContacts()) askForContacts()
        }
    }

    private fun askToStartLine(key: String) {
        val hearth = prefs.getString("hearth", null) ?: return
        AlertDialog.Builder(this)
            .setTitle("Use this phone as the Request line?")
            .setMessage(
                "When someone on your list texts this phone asking for a movie or show, the text " +
                    "is sent to your Hearth at $hearth, and Hearth can send short replies from this " +
                    "phone's number.\n\n" +
                    "Android will now ask for two permissions: reading incoming texts, and sending " +
                    "texts. Hearth does not read your old messages. After that it asks about chat " +
                    "messages, which need one more setting.\n\n" +
                    "You can turn it off any time in Hearth: Settings, Request line.",
            )
            .setNegativeButton("Not now", null)
            .setPositiveButton("Continue") { _, _ ->
                lineKey = key
                textPermissions.launch(
                    buildList {
                        add(Manifest.permission.RECEIVE_SMS)
                        add(Manifest.permission.SEND_SMS)
                        // The notification that shows the line is on (Android 13 and later ask).
                        if (Build.VERSION.SDK_INT >= 33) add(Manifest.permission.POST_NOTIFICATIONS)
                    }.toTypedArray(),
                )
            }
            .show()
    }

    /* ---------- small helpers ---------- */

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    private fun margins(top: Int) = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT,
    ).apply { topMargin = top }

    private fun button(label: String, primary: Boolean, onClick: () -> Unit) = Button(this).apply {
        text = label
        isAllCaps = false
        textSize = 16f
        setTextColor(if (primary) BG else GOLD)
        setBackgroundColor(if (primary) GOLD else PANEL)
        minHeight = dp(52)
        setOnClickListener { onClick() }
    }

    private fun field(hint: String) = EditText(this).apply {
        this.hint = hint
        setHintTextColor(FAINT)
        setTextColor(INK)
        textSize = 16f
        setSingleLine()
        setBackgroundColor(PANEL)
        setPadding(dp(14), dp(12), dp(14), dp(12))
        gravity = Gravity.CENTER_VERTICAL
        layoutParams = margins(top = dp(10))
        importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
    }

    companion object {
        val BG = Color.parseColor("#0b0d12")
        val PANEL = Color.parseColor("#171b24")
        val GOLD = Color.parseColor("#ff8a1a")
        val INK = Color.parseColor("#f2ede4")
        val MUTED = Color.parseColor("#a8a29a")
        val FAINT = Color.parseColor("#6b675f")
        val BAD = Color.parseColor("#ff6b6b")
    }
}
