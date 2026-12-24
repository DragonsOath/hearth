package com.dragonsoath.hearthcamera

import android.Manifest
import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.core.content.IntentCompat
import androidx.activity.compose.BackHandler
import com.dragonsoath.hearthcamera.core.Days
import com.dragonsoath.hearthcamera.core.FolderLists
import com.dragonsoath.hearthcamera.core.FolderSync
import com.dragonsoath.hearthcamera.core.Invite
import com.dragonsoath.hearthcamera.core.Invites
import com.dragonsoath.hearthcamera.core.Joining
import com.dragonsoath.hearthcamera.core.PhoneFolders
import com.dragonsoath.hearthcamera.core.RemoteAsset
import com.dragonsoath.hearthcamera.core.Viewer
import com.dragonsoath.hearthcamera.core.UrlHttp
import com.dragonsoath.hearthcamera.core.Updates
import com.dragonsoath.hearthcamera.ui.Busy
import com.dragonsoath.hearthcamera.ui.CameraActions
import com.dragonsoath.hearthcamera.ui.CameraScreen
import com.dragonsoath.hearthcamera.ui.CameraState
import com.dragonsoath.hearthcamera.ui.Eyebrow
import com.dragonsoath.hearthcamera.ui.FolderActions
import com.dragonsoath.hearthcamera.ui.FolderView
import com.dragonsoath.hearthcamera.ui.HomeFolder
import com.dragonsoath.hearthcamera.ui.HomeScreen
import com.dragonsoath.hearthcamera.ui.NoPictures
import com.dragonsoath.hearthcamera.ui.Pictures
import com.dragonsoath.hearthcamera.ui.PhotoViewer
import com.dragonsoath.hearthcamera.ui.VaultPictures
import com.dragonsoath.hearthcamera.ui.ViewerActions
import com.dragonsoath.hearthcamera.ui.HearthTheme
import com.dragonsoath.hearthcamera.ui.JoinScreen
import com.dragonsoath.hearthcamera.ui.Joined
import com.dragonsoath.hearthcamera.ui.Lead
import com.dragonsoath.hearthcamera.ui.Mark
import com.dragonsoath.hearthcamera.ui.MoveScreen
import com.dragonsoath.hearthcamera.ui.Page
import com.dragonsoath.hearthcamera.ui.PeopleScreen
import com.dragonsoath.hearthcamera.ui.PhotoPermission
import com.dragonsoath.hearthcamera.ui.Primary
import com.dragonsoath.hearthcamera.ui.Title
import com.dragonsoath.hearthcamera.ui.Welcome
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.time.LocalDate

class MainActivity : ComponentActivity() {
    private var invite by mutableStateOf<Invite?>(null)
    private var incoming by mutableStateOf<List<Uri>>(emptyList())
    private var refresh by mutableIntStateOf(0)
    private var resumed by mutableIntStateOf(0)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        read(intent)
        setContent { HearthTheme { App() } }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        read(intent)
    }

    /** While the camera is open, the volume buttons take the photo (a setting in the camera). */
    override fun onKeyDown(keyCode: Int, event: android.view.KeyEvent?): Boolean {
        val press = VolumeShutter.press
        if (press != null && (keyCode == android.view.KeyEvent.KEYCODE_VOLUME_UP || keyCode == android.view.KeyEvent.KEYCODE_VOLUME_DOWN)) {
            if (event?.repeatCount == 0) press()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onResume() {
        super.onResume()
        refresh++
        resumed++
    }

    private fun read(i: Intent?) {
        when (i?.action) {
            Intent.ACTION_VIEW -> i.data?.let { Invites.parse(it.toString(), BuildConfig.DEBUG) }?.let { invite = it }
            Intent.ACTION_SEND -> IntentCompat.getParcelableExtra(i, Intent.EXTRA_STREAM, Uri::class.java)?.let { incoming = listOf(it) }
            Intent.ACTION_SEND_MULTIPLE -> incoming = IntentCompat.getParcelableArrayListExtra(i, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
        }
    }

    @Composable
    private fun App() {
        val store = remember { Store(this) }
        val scope = rememberCoroutineScope()
        @Suppress("UNUSED_EXPRESSION") refresh
        var joined by remember { mutableStateOf<String?>(null) }
        var viewing by remember { mutableStateOf<Folder?>(null) }
        var copying by remember { mutableStateOf(false) }
        var update by remember { mutableStateOf<String?>(null) }
        var tick by remember { mutableIntStateOf(0) }
        val bump = { tick++; refresh++ }
        val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { bump() }
        val removeOriginals = rememberLauncherForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { bump() }

        var whoSees by remember { mutableStateOf<Folder?>(null) }
        // Round two: home is the folders; the camera is one tap away; a folder opens its photos.
        val library = remember { Library(this, store) }
        var cameraOpen by remember { mutableStateOf(false) }
        var shown by remember { mutableStateOf<Pair<List<RemoteAsset>, Int>?>(null) }
        var home by remember { mutableStateOf<List<HomeFolder>>(emptyList()) }
        var refreshing by remember { mutableStateOf(false) }
        var notifyNew by remember { mutableStateOf(store.notifyNew) }
        val reload: () -> Unit = {
            scope.launch {
                refreshing = true
                home = library.loadAll(store.folders())
                refreshing = false
            }
        }
        LaunchedEffect(resumed, tick) { home = store.folders().map(library::cached); reload() }
        val deletePhone = rememberLauncherForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { r ->
            if (r.resultCode == RESULT_OK) { SyncWorker.now(this); reload() }
        }
        // The camera button on a folder's screens: the camera opens saving to that folder.
        val cameraFrom: (Folder) -> Folder = { f ->
            val now = store.current() ?: f
            val target = FolderLists.cameraTarget(f.known(), now.known())
            if (target.albumId == f.albumId) f else now
        }
        val openCamera: (Folder) -> Unit = { f ->
            store.setCurrent(cameraFrom(f).albumId)
            shown = null
            viewing = null
            cameraOpen = true
        }
        BackHandler(shown != null || viewing != null || cameraOpen) {
            when {
                shown != null -> shown = null
                viewing != null -> { viewing = null; reload() }
                else -> cameraOpen = false
            }
        }
        // Hearth's list of this person's folders: ones others made and shared, renames, finished events.
        LaunchedEffect(resumed) {
            withContext(Dispatchers.IO) { runCatching { store.refresh() } }
            tick++
        }

        LaunchedEffect(Unit) {
            update = withContext(Dispatchers.IO) {
                runCatching { UrlHttp().call("GET", Updates.LATEST) }.getOrNull()
                    ?.takeIf { it.ok }?.let { Updates.newer(BuildConfig.VERSION_NAME, it.text) }
            }
        }

        val inv = invite
        val folders = store.folders()
        when {
            inv != null -> JoinScreen(
                inv,
                load = { withContext(Dispatchers.IO) { Joining.info(UrlHttp(), inv) } },
                join = {
                    val j = withContext(Dispatchers.IO) { Joining.accept(UrlHttp(), inv, BuildConfig.DEBUG) }
                    val f = store.join(j)
                    if (!f.isDefault) store.setCurrent(f.albumId)
                    SyncWorker.schedule(this)
                    joined = f.name
                    invite = null
                },
                onCancel = { invite = null },
            )
            folders.isEmpty() -> Welcome(
                BuildConfig.DEBUG,
                onInvite = { invite = it },
                clipboard = {
                    val cm = getSystemService(android.content.ClipboardManager::class.java)
                    runCatching { cm?.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(this)?.toString() }.getOrNull()
                },
            )
            !Permissions.canReadPhotos(this) -> {
                val onlySome = Permissions.onlySome(this)
                PhotoPermission(store.current()?.name ?: "shared", onlySome) {
                    if (onlySome) startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
                    else ask.launch(Permissions.photos())
                }
            }
            joined != null -> Joined(joined!!) { joined = null; SyncWorker.now(this) }
            copying -> Busy("Moving into the folder...")
            incoming.isNotEmpty() -> MoveScreen(incoming.size, store.active(), store.finished(), onPick = { f ->
                val uris = incoming
                copying = true
                scope.launch {
                    val moved = withContext(Dispatchers.IO) { uris.mapNotNull { u -> runCatching { copyInto(u, f) }.getOrNull()?.let { u } } }
                    copying = false
                    incoming = emptyList()
                    SyncWorker.now(this@MainActivity)
                    // Moving, not copying: Android asks the person before the originals go.
                    val media = moved.filter { it.authority == MediaStore.AUTHORITY }
                    if (Build.VERSION.SDK_INT >= 30 && media.isNotEmpty()) runCatching {
                        val pi = MediaStore.createDeleteRequest(contentResolver, media)
                        removeOriginals.launch(IntentSenderRequest.Builder(pi.intentSender).build())
                    }
                }
            }, onCancel = { incoming = emptyList() })
            viewing != null && shown != null -> {
                val f = viewing!!
                val immich = store.immich(f)
                val data = home.firstOrNull { it.folder.albumId == f.albumId } ?: library.cached(f)
                if (immich == null) viewing = null
                else {
                    val viewer = remember(f.albumId) { Viewer(immich) }
                    val pictures = remember(f.albumId) { VaultPictures(viewer, cacheDir) }
                    PhotoViewer(
                        shown!!.first, shown!!.second, data.info?.people.orEmpty(), f.userId, data.info?.activity ?: true, pictures,
                        ViewerActions(
                            activity = { id -> withContext(Dispatchers.IO) { viewer.activity(f.albumId, id) } },
                            like = { id -> withContext(Dispatchers.IO) { viewer.like(f.albumId, id) } },
                            remove = { id -> withContext(Dispatchers.IO) { viewer.remove(id) } },
                            comment = { id, text -> withContext(Dispatchers.IO) { viewer.comment(f.albumId, id, text) } },
                            save = { a -> library.save(f, a) },
                            share = { a -> library.share(this@MainActivity, f, a) },
                            delete = { a ->
                                val copy = withContext(Dispatchers.IO) { library.phoneCopy(f, a) }
                                if (copy != null && Build.VERSION.SDK_INT >= 30) {
                                    val pi = MediaStore.createDeleteRequest(contentResolver, listOf(copy))
                                    deletePhone.launch(IntentSenderRequest.Builder(pi.intentSender).build())
                                } else {
                                    withContext(Dispatchers.IO) { FolderSync(f.dir, f.albumId, f.userId, immich, store.ledger(f), store.hashes(f)).forget(a.id) }
                                    reload()
                                }
                                shown = null
                            },
                            video = { a -> viewer.videoUrl(a.id) to viewer.headers() },
                        ),
                        onBack = { shown = null },
                        cameraSaving = cameraFrom(f).name,
                        onCamera = { openCamera(f) },
                    )
                }
            }
            viewing != null -> {
                val f = viewing!!
                val immich = store.immich(f)
                val data = home.firstOrNull { it.folder.albumId == f.albumId } ?: library.cached(f)
                if (immich == null) viewing = null
                else {
                    val pictures = remember(f.albumId) { VaultPictures(Viewer(immich), cacheDir) }
                    var loading by remember(f.albumId) { mutableStateOf(false) }
                    val open = {
                        scope.launch {
                            loading = true
                            val fresh = library.load(f)
                            home = home.map { if (it.folder.albumId == f.albumId) fresh else it }.ifEmpty { listOf(fresh) }
                            store.looked(f.albumId)
                            loading = false
                        }
                    }
                    LaunchedEffect(f.albumId) { open() }
                    FolderView(
                        f, data.info, data.items, f.userId, pictures, loading,
                        FolderActions(
                            back = { viewing = null; reload() },
                            refresh = { open() },
                            open = { list, i -> shown = list to i },
                            syncNow = { SyncWorker.now(this) },
                            openInImmich = { library.openInImmich(this, f) },
                            leave = {
                                scope.launch {
                                    withContext(Dispatchers.IO) {
                                        runCatching { FolderSync(f.dir, f.albumId, f.userId, immich, store.ledger(f), store.hashes(f)).leave() }
                                    }
                                    store.leave(f)
                                    viewing = null
                                    bump()
                                }
                            },
                            whoCanSee = if (f.mine && store.hearth(f) != null) ({ whoSees = f }) else null,
                            camera = { openCamera(f) },
                        ),
                        cameraSaving = cameraFrom(f).name,
                    )
                }
            }
            whoSees != null -> {
                val f = whoSees!!
                val hearth = store.hearth(f)
                if (hearth == null) whoSees = null
                else PeopleScreen(
                    f,
                    load = { withContext(Dispatchers.IO) { hearth.people(f.albumId) } },
                    save = { ids -> withContext(Dispatchers.IO) { hearth.setPeople(f.albumId, ids) } },
                    onDone = { whoSees = null },
                )
            }
            !cameraOpen -> {
                val current = store.current() ?: store.defaultFolder()!!
                val sources = remember { mutableMapOf<String, Pictures>() }
                HomeScreen(
                    home.ifEmpty { store.folders().map(library::cached) },
                    { f -> sources.getOrPut(f.albumId) { store.immich(f)?.let { VaultPictures(Viewer(it), cacheDir) } ?: NoPictures } },
                    refreshing, current.name, notifyNew, store.status,
                    onRefresh = reload,
                    onOpen = { viewing = it },
                    onCamera = { cameraOpen = true },
                    onNotifyNew = { on ->
                        store.notifyNew = on
                        notifyNew = on
                        if (on && Build.VERSION.SDK_INT >= 33) ask.launch(arrayOf(Manifest.permission.POST_NOTIFICATIONS))
                    },
                )
            }
            !Permissions.camera(this) -> Page {
                Mark()
                Eyebrow("Camera")
                Title("Allow the camera")
                Lead("Photos and videos you take here go straight into the shared folder. The microphone is for videos' sound.")
                Primary("Allow") {
                    ask.launch(
                        listOfNotNull(
                            Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO,
                            if (Build.VERSION.SDK_INT >= 33) Manifest.permission.POST_NOTIFICATIONS else null,
                        ).toTypedArray(),
                    )
                }
            }
            else -> {
                val current = store.current()!!
                val default = store.defaultFolder()!!
                val today = LocalDate.now()
                val pulse = remember(tick) { Days.pulse(today, store.lastOpened, !current.isDefault) }
                LaunchedEffect(Unit) { store.lastOpened = today }
                CameraScreen(
                    CameraState(current, default, store.active(), pulse, store.status, store.notes, store.held(), update, canMake = store.hearth(current) != null),
                    CameraActions(
                        switchTo = { store.setCurrent(it.albumId); bump() },
                        markDone = { store.markDone(it.albumId); bump() },
                        saved = { store.tookPhoto(it.albumId); SyncWorker.now(this); bump() },
                        openFolder = { viewing = it },
                        dismissNote = { n -> store.notes = store.notes - n; bump() },
                        removeHeld = { id -> store.allowRemove = store.allowRemove + id; store.setHeld(id, 0); SyncWorker.now(this); bump() },
                        getUpdate = { update?.let { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(Updates.download(it)))) } },
                        newFolder = { name ->
                            val hearth = store.hearth(current)
                            if (hearth == null) "This vault can't make folders from the camera yet."
                            else withContext(Dispatchers.IO) { runCatching { hearth.make(name, current.albumId) } }.fold(
                                onSuccess = { made -> store.made(made, current); SyncWorker.now(this); bump(); null },
                                onFailure = { it.message ?: "That didn't work just now." },
                            )
                        },
                        whoCanSee = { whoSees = it },
                        home = { cameraOpen = false },
                        savePrefs = { store.cameraPrefs = it },
                    ),
                    initial = remember { store.cameraPrefs },
                )
            }
        }
    }

    /** Copies a shared photo or video into the folder (Pictures/Hearth Shared/<folder>). */
    private fun copyInto(source: Uri, folder: Folder) {
        val r = contentResolver
        val mime = r.getType(source) ?: "image/jpeg"
        val name = r.query(source, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) c.getString(0) else null
        } ?: "shared_${System.currentTimeMillis()}.${if (mime.startsWith("video")) "mp4" else "jpg"}"
        val video = mime.startsWith("video")
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, mime)
            put(MediaStore.MediaColumns.RELATIVE_PATH, PhoneFolders.relativePath(folder.phoneName))
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val target = r.insert(if (video) MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
            ?: error("Couldn't add to the folder")
        r.openInputStream(source)!!.use { input -> r.openOutputStream(target)!!.use { input.copyTo(it) } }
        r.update(target, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
    }
}
