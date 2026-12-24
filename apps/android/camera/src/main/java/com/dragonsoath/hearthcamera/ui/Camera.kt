package com.dragonsoath.hearthcamera.ui

import android.app.Activity
import android.Manifest
import android.content.Intent
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.RenderEffect
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.util.Size
import android.view.WindowManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.ImageCapture
import androidx.camera.video.Recording
import androidx.camera.view.PreviewView
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.Group
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.stateDescription
import com.dragonsoath.hearthcamera.core.Sync
import com.dragonsoath.hearthcamera.core.SyncFlag
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Undo
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Cameraswitch
import androidx.compose.material.icons.filled.FlashAuto
import androidx.compose.material.icons.filled.FlashOff
import androidx.compose.material.icons.filled.FlashOn
import androidx.compose.material.icons.filled.Grid3x3
import androidx.compose.material.icons.filled.GridOff
import androidx.compose.material.icons.filled.MicOff
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PhotoLibrary
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Timer
import androidx.compose.material.icons.filled.TimerOff
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.dragonsoath.hearthcamera.CameraEngine
import com.dragonsoath.hearthcamera.CameraSupport
import com.dragonsoath.hearthcamera.Folder
import com.dragonsoath.hearthcamera.Permissions
import com.dragonsoath.hearthcamera.VolumeShutter
import com.dragonsoath.hearthcamera.core.CameraPrefs
import com.dragonsoath.hearthcamera.core.Filter
import com.dragonsoath.hearthcamera.core.Flash
import com.dragonsoath.hearthcamera.core.Frame
import com.dragonsoath.hearthcamera.core.Lenses
import com.dragonsoath.hearthcamera.core.PhoneFolders
import com.dragonsoath.hearthcamera.core.Ratio
import com.dragonsoath.hearthcamera.core.Shoot
import com.dragonsoath.hearthcamera.core.Sound
import com.dragonsoath.hearthcamera.core.Timer
import com.dragonsoath.hearthcamera.core.VideoSound
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/** What the camera screen needs from the app. */
class CameraState(
    val current: Folder,
    val default: Folder,
    val active: List<Folder>,
    val pulse: Boolean,
    val status: String,
    val notes: List<String>,
    val held: Map<String, Int>,
    val update: String?,
    /** The + in the picker: this vault lets the app make folders. */
    val canMake: Boolean = false,
)

class CameraActions(
    val switchTo: (Folder) -> Unit,
    val markDone: (Folder) -> Unit,
    val saved: (Folder) -> Unit,
    val openFolder: (Folder) -> Unit,
    val dismissNote: (String) -> Unit,
    val removeHeld: (String) -> Unit,
    val getUpdate: () -> Unit,
    /** The +: makes a folder by name and switches to it; returns what went wrong, or null. */
    val newFolder: suspend (String) -> String? = { null },
    /** "Who can see this", for a folder the person made. */
    val whoCanSee: (Folder) -> Unit = {},
    /** Back to the folders (home). */
    val home: () -> Unit = {},
    /** The camera's settings changed (remembered between uses). */
    val savePrefs: (CameraPrefs) -> Unit = {},
)

/** The camera as it is right now, for the controls (drawn on the computer for screenshots too). */
data class CameraUi(
    val prefs: CameraPrefs = CameraPrefs(),
    val support: CameraSupport = CameraSupport(),
    val zoom: Float = 1f,
    val zooming: Boolean = false,
    val recording: Boolean = false,
    val paused: Boolean = false,
    val seconds: Int = 0,
    val countdown: String? = null,
    val focus: Offset? = null,
    val locked: Boolean = false,
    val exposure: Int = 0,
    val last: ImageBitmap? = null,
    /** Goes up each time a photo or video is saved (the tick by the thumbnail). */
    val savedCount: Int = 0,
    val whiteScreen: Boolean = false,
    val burst: Int = 0,
    /** In Video: whether what is recorded gets its sound (the camera says so when it doesn't). */
    val sound: Sound = Sound.ON,
)

/** What the controls do. */
class CameraControls(
    val prefs: (CameraPrefs) -> Unit = {},
    val shoot: () -> Unit = {},
    val burst: (Boolean) -> Unit = {},
    val pause: () -> Unit = {},
    val flip: () -> Unit = {},
    val zoomTo: (Float) -> Unit = {},
    val pinch: (Float) -> Unit = {},
    val pinchEnd: () -> Unit = {},
    val tap: (Offset, Boolean) -> Unit = { _, _ -> },
    val exposure: (Int) -> Unit = {},
    /** The "no sound" line was tapped: ask for the microphone, or open the phone's settings when Android no longer asks. */
    val allowMic: () -> Unit = {},
)

/** The camera, on the phone: CameraX underneath, the controls on top. */
@Composable
fun CameraScreen(state: CameraState, act: CameraActions, initial: CameraPrefs = CameraPrefs()) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val scope = rememberCoroutineScope()
    val engine = remember { CameraEngine(context) }
    var ui by remember { mutableStateOf(CameraUi(prefs = initial)) }
    var ready by remember { mutableStateOf(false) }
    var recording by remember { mutableStateOf<Recording?>(null) }
    var timerJob by remember { mutableStateOf<Job?>(null) }
    var burstJob by remember { mutableStateOf<Job?>(null) }
    val askPlace = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { got ->
        if (got.values.none { it }) ui = ui.copy(prefs = ui.prefs.copy(location = false)).also { act.savePrefs(it.prefs) }
    }
    // The microphone, for videos' sound. It is asked for the moment Video is chosen without it
    // (a phone that joined by scanning the invite was only ever asked for the camera), and the
    // "no sound" line asks again. Once Android stops asking, the line opens the app's settings.
    var micAsked by remember { mutableStateOf(false) }
    var micTapped by remember { mutableStateOf(0L) }
    val askMic = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (!ui.recording) ui = ui.copy(sound = VideoSound.of(granted))
        // Refused again at once, with no question shown: Android has stopped asking.
        val unasked = micTapped > 0 && SystemClock.elapsedRealtime() - micTapped < 500
        micTapped = 0
        if (!granted && unasked) runCatching {
            context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)))
        }
    }
    val view = remember { PreviewView(context).apply { implementationMode = PreviewView.ImplementationMode.COMPATIBLE } }
    val prefs = ui.prefs

    // The screen flash: the whole screen white and at full brightness for a selfie in the dark.
    val window = (context as? Activity)?.window
    val screenFlash = remember {
        object : ImageCapture.ScreenFlash {
            override fun apply(expirationTimeMillis: Long, listener: ImageCapture.ScreenFlashListener) {
                ui = ui.copy(whiteScreen = true)
                window?.let { w -> w.attributes = w.attributes.apply { screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_FULL } }
                view.postDelayed({ listener.onCompleted() }, 250)
            }
            override fun clear() {
                ui = ui.copy(whiteScreen = false)
                window?.let { w -> w.attributes = w.attributes.apply { screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE } }
            }
        }
    }

    LaunchedEffect(Unit) {
        runCatching { engine.start() }
        ui = ui.copy(support = engine.support(prefs.front))
        ready = true
    }
    // Bind again when something that changes the camera itself changes.
    LaunchedEffect(ready, prefs.front, prefs.shoot, prefs.ratio, prefs.quality, prefs.fps60, prefs.stabilise, prefs.mirror) {
        if (!ready) return@LaunchedEffect
        val support = engine.support(prefs.front)
        val shoot = if (prefs.shoot in support.modes) prefs.shoot else Shoot.PHOTO
        val p = prefs.copy(shoot = shoot)
        if (!engine.bind(owner, view.surfaceProvider, p, screenFlash.takeIf { support.screenFlash })) {
            // A maker's mode that wouldn't start: plain Photo instead.
            engine.bind(owner, view.surfaceProvider, p.copy(shoot = Shoot.PHOTO), null)
        }
        ui = ui.copy(support = support, prefs = p, zoom = 1f, focus = null, locked = false, exposure = 0)
    }
    LaunchedEffect(prefs.flash) { engine.setFlash(prefs, true) }
    LaunchedEffect(ready, prefs.shoot) {
        if (!ready || ui.recording) return@LaunchedEffect
        val video = prefs.shoot == Shoot.VIDEO
        val allowed = Permissions.microphone(context)
        ui = ui.copy(sound = if (video) VideoSound.of(allowed) else Sound.ON)
        if (VideoSound.shouldAsk(video, allowed, micAsked)) {
            micAsked = true
            askMic.launch(Manifest.permission.RECORD_AUDIO)
        }
    }
    // Back from the phone's settings: the microphone may be allowed now.
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        if (!ui.recording && ui.prefs.shoot == Shoot.VIDEO) ui = ui.copy(sound = VideoSound.of(Permissions.microphone(context)))
    }
    // A live look on the preview (Android 12+); the saved photo gets it either way.
    LaunchedEffect(prefs.filter) {
        if (Build.VERSION.SDK_INT >= 31) view.setRenderEffect(
            if (prefs.filter == Filter.NATURAL) null else RenderEffect.createColorFilterEffect(ColorMatrixColorFilter(ColorMatrix(prefs.filter.matrix))),
        )
    }
    DisposableEffect(Unit) { onDispose { engine.stop(); VolumeShutter.press = null } }

    // How long the video has run.
    LaunchedEffect(ui.recording, ui.paused) {
        while (ui.recording && !ui.paused) { delay(1000); ui = ui.copy(seconds = ui.seconds + 1) }
    }

    fun setPrefs(p: CameraPrefs) {
        if (p.location && !ui.prefs.location && !Permissions.location(context)) askPlace.launch(Permissions.locationAsk)
        ui = ui.copy(prefs = p)
        act.savePrefs(p)
    }

    fun place() = if (ui.prefs.location) CameraEngine.lastPlace(context) else null
    fun thumb(uri: android.net.Uri?) {
        if (uri == null) return
        scope.launch {
            val bmp = runCatching { context.contentResolver.loadThumbnail(uri, Size(240, 240), null).asImageBitmap() }.getOrNull()
            ui = ui.copy(last = bmp ?: ui.last, savedCount = ui.savedCount + 1)
        }
    }

    fun snap(folder: Folder) {
        engine.takePhoto(PhoneFolders.relativePath(folder.phoneName), ui.prefs, place()) { uri ->
            if (uri != null) { act.saved(folder); thumb(uri) }
        }
    }

    fun shoot() {
        val folder = state.current
        if (ui.prefs.shoot == Shoot.VIDEO) {
            val r = recording
            if (r != null) {
                r.stop()
                recording = null
                ui = ui.copy(recording = false, paused = false, seconds = 0, sound = VideoSound.of(Permissions.microphone(context)))
                return
            }
            val allowed = Permissions.microphone(context)
            recording = engine.record(
                PhoneFolders.relativePath(folder.phoneName), allowed, place(),
                mic = { m -> if (ui.recording) ui = ui.copy(sound = VideoSound.of(allowed, m)) },
            ) { uri ->
                if (uri != null) { act.saved(folder); thumb(uri) }
            }
            ui = ui.copy(recording = recording != null, seconds = 0, sound = VideoSound.of(allowed))
            return
        }
        if (timerJob?.isActive == true) { timerJob?.cancel(); ui = ui.copy(countdown = null); return }
        val steps = Frame.countdown(ui.prefs.timer)
        if (steps.isEmpty()) snap(folder)
        else timerJob = scope.launch {
            for (s in steps) { ui = ui.copy(countdown = s); delay(1000) }
            ui = ui.copy(countdown = null)
            snap(folder)
        }
    }
    DisposableEffect(Unit) {
        VolumeShutter.press = { if (ui.prefs.volumeShutter) shoot() }
        onDispose { VolumeShutter.press = null }
    }

    val ctl = CameraControls(
        prefs = ::setPrefs,
        shoot = ::shoot,
        burst = { on ->
            burstJob?.cancel()
            if (on && ui.prefs.shoot == Shoot.PHOTO) burstJob = scope.launch {
                var n = 0
                while (n < 30) { n++; ui = ui.copy(burst = n); snap(state.current); delay(280) }
            } else ui = ui.copy(burst = 0)
        },
        pause = { recording?.let { r -> if (ui.paused) r.resume() else r.pause(); ui = ui.copy(paused = !ui.paused) } },
        flip = { setPrefs(ui.prefs.copy(front = !ui.prefs.front)) },
        zoomTo = { z -> engine.zoom(z); ui = ui.copy(zoom = z) },
        pinch = { factor ->
            val z = (ui.zoom * factor).coerceIn(ui.support.zoomMin, ui.support.zoomMax.coerceAtLeast(ui.support.zoomMin))
            engine.zoom(z)
            ui = ui.copy(zoom = z, zooming = true)
        },
        pinchEnd = { if (ui.zooming) ui = ui.copy(zooming = false) },
        tap = { at, lock ->
            engine.focus(view.meteringPointFactory.createPoint(at.x, at.y), lock)
            engine.exposure(0)
            ui = ui.copy(focus = at, locked = lock, exposure = 0)
        },
        exposure = { i -> engine.exposure(i); ui = ui.copy(exposure = i) },
        allowMic = {
            micTapped = SystemClock.elapsedRealtime()
            askMic.launch(Manifest.permission.RECORD_AUDIO)
        },
    )

    CameraLayout(state, act, ui, ctl) {
        AndroidView({ view }, Modifier.fillMaxSize(), update = {
            it.scaleType = if (ui.prefs.ratio == Ratio.FULL) PreviewView.ScaleType.FILL_CENTER else PreviewView.ScaleType.FIT_CENTER
        })
    }
}

/** The camera's controls over any preview: drawn on the computer for screenshots too. */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun CameraLayout(
    state: CameraState,
    act: CameraActions,
    ui: CameraUi,
    ctl: CameraControls,
    preview: @Composable () -> Unit,
) {
    var picking by remember { mutableStateOf(false) }
    var naming by remember { mutableStateOf(false) }
    var askDone by remember { mutableStateOf(false) }
    var settings by remember { mutableStateOf(false) }
    var looks by remember { mutableStateOf(false) }
    var allLenses by remember { mutableStateOf(false) }
    val p = ui.prefs
    val s = ui.support
    val video = p.shoot == Shoot.VIDEO
    val inEvent = !state.current.isDefault
    val tint = Hearth.tint(state.current.color)
    val pulse = remember { Animatable(1f) }
    val still = reducedMotion()
    LaunchedEffect(state.pulse) {
        if (state.pulse && !still) {
            pulse.animateTo(1.12f, tween(260, easing = Motion.In))
            pulse.animateTo(1f, tween(420, easing = Motion.Out))
        }
    }
    // The full row of lenses steps back by itself once a lens is chosen or it is left alone.
    LaunchedEffect(allLenses, ui.zoom) { if (allLenses) { delay(4000); allLenses = false } }

    Box(Modifier.fillMaxSize().background(Color.Black)) {
        preview()
        // Tap to focus and light; hold to lock; pinch to zoom; double-tap to flip.
        Box(
            Modifier.fillMaxSize()
                .pointerInput(s.canFlip, ui.recording, p.panel, allLenses) {
                    detectTapGestures(
                        // A tap outside the open panel (or the row of lenses) closes it; otherwise it focuses.
                        onTap = { if (p.panel || allLenses) { allLenses = false; if (p.panel) ctl.prefs(p.copy(panel = false)) } else ctl.tap(it, false) },
                        onLongPress = { ctl.tap(it, true) },
                        onDoubleTap = { if (s.canFlip && !ui.recording) ctl.flip() },
                    )
                }
                .pointerInput(Unit) { detectTransformGestures { _, _, zoom, _ -> if (zoom != 1f) ctl.pinch(zoom) } }
                .pointerInput(Unit) {
                    awaitPointerEventScope {
                        while (true) {
                            val e = awaitPointerEvent()
                            if (e.changes.none { it.pressed }) ctl.pinchEnd()
                        }
                    }
                },
        )
        if (p.grid) Grid()
        if (p.ratio == Ratio.SQUARE && !video) SquareMask()
        ui.focus?.let { FocusRing(it, ui.locked, ui.exposure, s, ctl) }
        if (ui.zooming) Text(
            Lenses.label(ui.zoom), color = Color.White, fontSize = 22.sp, fontWeight = FontWeight.SemiBold,
            modifier = Modifier.align(Alignment.Center).clip(RoundedCornerShape(14.dp)).background(Color(0x88000000)).padding(horizontal = 16.dp, vertical = 8.dp),
        )
        ui.countdown?.let { c ->
            AnimatedContent(c, Modifier.align(Alignment.Center), transitionSpec = { (scaleIn(initialScale = 1.4f) + fadeIn()) togetherWith fadeOut() }, label = "count") {
                Text(it, color = Color.White, fontSize = 96.sp, fontWeight = FontWeight.Bold)
            }
        }
        if (ui.whiteScreen) Box(Modifier.fillMaxSize().background(Color.White))

        // Top: back to the folders, flash, timer, shape, grid, looks, settings.
        Column(Modifier.statusBarsPadding().fillMaxWidth()) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                TopButton(Icons.AutoMirrored.Filled.ArrowBack, "Back to the folders", act.home)
                Spacer(Modifier.weight(1f))
                if (s.hasFlash || s.screenFlash) {
                    // Video has a torch: on or off (auto means off there).
                    val shown = if (video && p.flash == Flash.AUTO) Flash.OFF else p.flash
                    val next = if (video) (if (shown == Flash.ON) Flash.OFF else Flash.ON) else Flash.entries[(p.flash.ordinal + 1) % Flash.entries.size]
                    IconButton({ ctl.prefs(p.copy(flash = next)) }, Modifier.size(48.dp)) {
                        Crossfade(shown, label = "flash") { f ->
                            Icon(
                                when (f) { Flash.OFF -> Icons.Filled.FlashOff; Flash.AUTO -> Icons.Filled.FlashAuto; Flash.ON -> Icons.Filled.FlashOn },
                                "${f.label}${if (video) " (torch)" else if (s.screenFlash) " (screen)" else ""}. Tap to change",
                                tint = if (f == Flash.OFF) Color.White else Hearth.Brass,
                            )
                        }
                    }
                }
                if (!video) IconButton({ ctl.prefs(p.copy(timer = Timer.entries[(p.timer.ordinal + 1) % Timer.entries.size])) }, Modifier.size(48.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(if (p.timer == Timer.OFF) Icons.Filled.TimerOff else Icons.Filled.Timer, "${p.timer.label}. Tap to change", tint = if (p.timer == Timer.OFF) Color.White else Hearth.Brass)
                        if (p.timer != Timer.OFF) Text("${p.timer.seconds}", color = Hearth.Brass, fontSize = 12.sp)
                    }
                }
                if (!video) TextButton({ ctl.prefs(p.copy(ratio = Ratio.entries[(p.ratio.ordinal + 1) % Ratio.entries.size])) }, Modifier.semantics { contentDescription = "Shape ${p.ratio.label}. Tap to change" }) {
                    SwapText(p.ratio.label, Color.White, 14)
                }
                IconButton({ ctl.prefs(p.copy(grid = !p.grid)) }, Modifier.size(48.dp)) {
                    Icon(if (p.grid) Icons.Filled.Grid3x3 else Icons.Filled.GridOff, if (p.grid) "Grid on" else "Grid off", tint = if (p.grid) Hearth.Brass else Color.White)
                }
                if (!video) IconButton({ looks = !looks }, Modifier.size(48.dp)) {
                    Icon(Icons.Filled.AutoAwesome, "Looks: ${p.filter.label}", tint = if (p.filter == Filter.NATURAL) Color.White else Hearth.Brass)
                }
                IconButton({ settings = true }, Modifier.size(48.dp)) { Icon(Icons.Filled.Tune, "Camera settings", tint = Color.White) }
            }
            // Notes, a waiting question, and updates: quiet cards, never pop-ups.
            Column(Modifier.padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                for (note in state.notes) Banner(note, "OK") { act.dismissNote(note) }
                for ((albumId, n) in state.held) {
                    val f = state.active.firstOrNull { it.albumId == albumId }?.name ?: "a folder"
                    Banner("$n left the $f folder on this phone. Remove them from the vault too? Or put them back to keep them shared.", "Remove") { act.removeHeld(albumId) }
                }
                state.update?.let { Banner("A new Hearth Camera ($it) is ready.", "Get it", act.getUpdate) }
            }
            if (ui.recording) Row(
                Modifier.align(Alignment.CenterHorizontally).padding(top = 8.dp).clip(RoundedCornerShape(12.dp)).background(Color(0x88000000)).padding(horizontal = 12.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.size(10.dp).clip(CircleShape).background(if (ui.paused) Hearth.Muted else Color(0xFFE53935)))
                Spacer(Modifier.width(8.dp))
                Text("%d:%02d".format(ui.seconds / 60, ui.seconds % 60) + if (ui.paused) "  Paused" else "", color = Color.White, fontSize = 15.sp)
                if (ui.sound != Sound.ON) {
                    Spacer(Modifier.width(10.dp))
                    Icon(Icons.Filled.MicOff, null, tint = Hearth.Brass, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(4.dp))
                    Text("No sound", color = Hearth.Brass, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }

        // Nothing covers the view down here: the shutter row, the modes, and one small chip for the
        // folder. Everything else about the folder waits in a panel the chip opens.
        val lenses = Lenses.buttons(s.zoomMin, s.zoomMax)
        val flag = Sync.flag(state.status)
        Column(
            Modifier.align(Alignment.BottomCenter).fillMaxWidth().navigationBarsPadding().padding(bottom = 16.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            if (looks && !video) LazyRow(Modifier.padding(bottom = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                items(Filter.entries.filter { it == Filter.NATURAL || s.liveFilters }) { f ->
                    Text(
                        f.label, color = if (p.filter == f) Color(0xFF1A0D05) else Color.White, fontSize = 14.sp,
                        modifier = Modifier.clip(RoundedCornerShape(16.dp)).background(if (p.filter == f) Hearth.Brass else Scrim)
                            .clickable { ctl.prefs(p.copy(filter = f)) }.padding(horizontal = 14.dp, vertical = 11.dp),
                    )
                }
            }
            // A video with no sound is never a surprise: one line says so, and (before recording) a tap fixes it.
            if (video) VideoSound.note(ui.sound, ui.recording)?.let { line ->
                val canAllow = ui.sound == Sound.NOT_ALLOWED && !ui.recording
                Row(
                    Modifier.padding(start = 16.dp, end = 16.dp, bottom = 8.dp).heightIn(min = 48.dp).clip(RoundedCornerShape(24.dp)).background(Scrim)
                        .border(1.dp, Hearth.Brass, RoundedCornerShape(24.dp))
                        .then(if (canAllow) Modifier.clickable(onClickLabel = "Allow the microphone", onClick = ctl.allowMic) else Modifier)
                        .semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }
                        .padding(horizontal = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Filled.MicOff, null, tint = Hearth.Brass, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(line, color = Color.White, fontSize = 14.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
            }
            FolderPanel(
                p.panel, state, tint.takeIf { inEvent }, flag,
                onPick = { picking = true },
                onBackToDefault = { askDone = true },
                onWho = { act.whoCanSee(state.current) },
                onClose = { ctl.prefs(p.copy(panel = false)) },
            )
            // Every lens at once, after holding the zoom button.
            AnimatedVisibility(
                allLenses && lenses.size > 1,
                enter = if (still) fadeIn(tween(0)) else scaleIn(spring(0.8f, Spring.StiffnessMedium), initialScale = 0.9f) + fadeIn(tween(120)),
                exit = if (still) fadeOut(tween(0)) else fadeOut(tween(Motion.EXIT, easing = Motion.Out)),
            ) {
                Row(
                    Modifier.padding(bottom = 8.dp).clip(RoundedCornerShape(28.dp)).background(Scrim).padding(4.dp),
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    val lit = Lenses.nearest(lenses, ui.zoom)
                    for (z in lenses) Box(
                        Modifier.size(48.dp).clip(CircleShape).background(if (z == lit) Color(0x55FFFFFF) else Color.Transparent).clickable { ctl.zoomTo(z); allLenses = false }
                            .semantics { contentDescription = "Zoom ${Lenses.label(z)}" },
                        contentAlignment = Alignment.Center,
                    ) { Text(Lenses.label(z), color = if (z == lit) Hearth.Brass else Color.White, fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                // Zoom, one button: a tap steps to the next lens, a hold shows them all. Pinching works anywhere.
                if (lenses.size > 1) Box(
                    Modifier.size(48.dp).clip(CircleShape).background(Scrim).border(1.dp, Color(0x55FFFFFF), CircleShape)
                        .combinedClickable(
                            onClickLabel = "Next lens", onLongClickLabel = "Show every lens",
                            onClick = { ctl.zoomTo(Lenses.next(lenses, ui.zoom)); allLenses = false },
                            onLongClick = { allLenses = !allLenses },
                        )
                        .semantics { contentDescription = "Zoom ${Lenses.label(ui.zoom)}" },
                    contentAlignment = Alignment.Center,
                ) { Text(Lenses.label(ui.zoom), color = if (Lenses.nearest(lenses, ui.zoom) == 1f) Color.White else Hearth.Brass, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.clearAndSetSemantics {}) }
                FolderChip(state.current.name, tint.takeIf { inEvent }, p.panel, flag, state.status, Modifier.scale(pulse.value)) { ctl.prefs(p.copy(panel = !p.panel)) }
            }
            Spacer(Modifier.height(12.dp))
            Row(Modifier.fillMaxWidth().padding(horizontal = 28.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                // The last photo, opening the folder; a tick when a new one is saved.
                Box(Modifier.size(56.dp)) {
                    Box(
                        Modifier.size(56.dp).clip(RoundedCornerShape(14.dp)).background(Scrim).border(1.5.dp, Color(0x88FFFFFF), RoundedCornerShape(14.dp))
                            .clickable { act.openFolder(state.current) }.semantics { contentDescription = "See ${state.current.name}" },
                        contentAlignment = Alignment.Center,
                    ) {
                        val last = ui.last
                        if (last != null) Image(last, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                        else Icon(Icons.Filled.PhotoLibrary, null, tint = Color.White)
                    }
                    if (ui.savedCount > 0) key(ui.savedCount) {
                        var show by remember { mutableStateOf(true) }
                        LaunchedEffect(Unit) { delay(1400); show = false }
                        if (show) Box(Modifier.align(Alignment.TopEnd).offset(6.dp, (-6).dp).size(22.dp).clip(CircleShape).background(Hearth.Night), contentAlignment = Alignment.Center) {
                            SuccessCheck(Modifier.size(16.dp))
                        }
                    }
                }
                Shutter(video, ui.recording, ui.burst, ctl.shoot) { ctl.burst(it) }
                if (ui.recording) IconButton(ctl.pause, Modifier.size(56.dp).clip(CircleShape).background(Scrim)) {
                    Crossfade(ui.paused, label = "pause") { Icon(if (it) Icons.Filled.PlayArrow else Icons.Filled.Pause, if (it) "Carry on recording" else "Pause", tint = Color.White) }
                } else if (s.canFlip) {
                    val turn by animateFloatAsState(if (p.front) 180f else 0f, tween(if (still) 0 else 320, easing = Motion.In), label = "flip")
                    IconButton(ctl.flip, Modifier.size(56.dp).clip(CircleShape).background(Scrim)) {
                        Icon(Icons.Filled.Cameraswitch, if (p.front) "Switch to the back camera" else "Switch to the front camera", tint = Color.White, modifier = Modifier.graphicsLayer { rotationY = turn })
                    }
                } else Spacer(Modifier.size(56.dp))
            }
            Spacer(Modifier.height(10.dp))
            // Photo, Video, and the maker's modes this phone offers: on a small backing of their own, not a band.
            LazyRow(Modifier.clip(RoundedCornerShape(24.dp)).background(Scrim).padding(horizontal = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                items(s.modes) { m ->
                    val on = p.shoot == m
                    Text(
                        m.label.uppercase(), color = if (on) Hearth.Brass else Color(0xDDFFFFFF), fontSize = 13.sp, letterSpacing = 1.5.sp,
                        fontWeight = if (on) FontWeight.Bold else FontWeight.Normal,
                        modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable(enabled = !ui.recording) { ctl.prefs(p.copy(shoot = m)) }.padding(horizontal = 10.dp, vertical = 12.dp),
                    )
                }
            }
        }
    }

    if (settings) ModalBottomSheet({ settings = false }, containerColor = Hearth.CardStrong) {
        Column(Modifier.padding(start = 20.dp, end = 20.dp, bottom = 28.dp)) {
            Text("Camera settings", color = Hearth.Cream, fontSize = 18.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(bottom = 8.dp))
            Toggle("Mirror selfies", "Saved as the screen shows them", p.mirror) { ctl.prefs(p.copy(mirror = it)) }
            Toggle("Location tag", "Where it was taken, in the photo's details", p.location) { ctl.prefs(p.copy(location = it)) }
            Toggle("Volume buttons take the photo", null, p.volumeShutter) { ctl.prefs(p.copy(volumeShutter = it)) }
            Text("Video", color = Hearth.Muted, fontSize = 13.sp, modifier = Modifier.padding(top = 12.dp, bottom = 4.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                for (q in s.qualities) Text(
                    q.label, color = if (p.quality == q) Color(0xFF1A0D05) else Hearth.Text, fontSize = 14.sp,
                    modifier = Modifier.clip(RoundedCornerShape(14.dp)).background(if (p.quality == q) Hearth.Brass else Color(0x22FFFFFF)).clickable { ctl.prefs(p.copy(quality = q)) }.padding(horizontal = 14.dp, vertical = 11.dp),
                )
            }
            if (s.fps60) Toggle("60 frames a second", "Smoother movement", p.fps60) { ctl.prefs(p.copy(fps60 = it)) }
            if (s.stabilise) Toggle("Steady video", "Smooths out shaky hands", p.stabilise) { ctl.prefs(p.copy(stabilise = it)) }
            Text("Hold the shutter for a burst. Night, Portrait, HDR and Retouch appear when this phone's maker offers them to other apps.", color = Hearth.Muted, fontSize = 13.sp, modifier = Modifier.padding(top = 12.dp))
        }
    }

    if (picking) ModalBottomSheet({ picking = false }, containerColor = Hearth.CardStrong) {
        Column(Modifier.padding(start = 20.dp, end = 20.dp, bottom = 28.dp)) {
            Text("Save to", color = Hearth.Cream, fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
            Text("Press and hold an event to mark it done.", color = Hearth.Muted, fontSize = 13.sp, modifier = Modifier.padding(bottom = 10.dp))
            for (f in state.active) Row(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp))
                    .background(if (f.albumId == state.current.albumId) Color(0x22FFFFFF) else Color.Transparent)
                    .combinedClickable(onClick = { act.switchTo(f); picking = false }, onLongClick = { if (!f.isDefault) { act.markDone(f); picking = false } })
                    .padding(horizontal = 14.dp, vertical = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.size(10.dp).clip(CircleShape).background(if (f.isDefault) Hearth.Muted else Hearth.tint(f.color)))
                Spacer(Modifier.width(12.dp))
                Text(f.name, color = Hearth.Text, fontSize = 16.sp, modifier = Modifier.weight(1f))
                if (f.isDefault) Text("default", color = Hearth.Muted, fontSize = 12.sp)
            }
            if (state.canMake) Row(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).clickable { picking = false; naming = true }.padding(horizontal = 10.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Filled.Add, null, tint = Hearth.Brass, modifier = Modifier.size(20.dp))
                Spacer(Modifier.width(10.dp))
                Text("New folder", color = Hearth.Brass, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
            }
        }
    }

    if (naming) NewFolderDialog(state.current.name, act.newFolder) { naming = false }

    if (askDone) AlertDialog(
        onDismissRequest = { askDone = false },
        containerColor = Hearth.CardStrong,
        title = { Text("Done with ${state.current.name}?", color = Hearth.Cream) },
        text = { Text("Finished events leave the camera's list. You can still move photos into it later.", color = Hearth.Muted) },
        confirmButton = { TextButton({ askDone = false; act.markDone(state.current); act.switchTo(state.default) }) { Text("Done", color = Hearth.Ember) } },
        dismissButton = { TextButton({ askDone = false; act.switchTo(state.default) }) { Text("Not yet", color = Hearth.Muted) } },
    )
}

/** What sits behind a control drawn straight on the view, so it reads on a bright scene without a band across it. */
private val Scrim = Color(0x99000000)
/** A sync problem that needs the person (never used for anything else). */
private val Alert = Color(0xFFFF6B5E)

private fun flagColor(flag: SyncFlag) = when (flag) {
    SyncFlag.FINE -> Color(0xFF3DDC97)
    SyncFlag.WAITING -> Hearth.Brass
    SyncFlag.PROBLEM -> Alert
}

/**
 * The one thing about the folder that stays on the view: its name. A tap opens the panel with the
 * rest and another closes it. While closed, a dot says when something is still to send (brass) or
 * needs looking at (red), so tucking the panel away never hides a problem.
 */
@Composable
private fun FolderChip(name: String, tint: Color?, open: Boolean, flag: SyncFlag, status: String, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val still = reducedMotion()
    val turn by animateFloatAsState(if (open) 180f else 0f, if (still) snap() else spring(0.7f, Spring.StiffnessMediumLow), label = "chevron")
    Box(modifier) {
        Row(
            Modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(24.dp)).background(Scrim)
                .border(1.dp, tint ?: Color(0x55FFFFFF), RoundedCornerShape(24.dp))
                .clickable(onClickLabel = if (open) "Close the folder panel" else "Open the folder panel", onClick = onClick)
                .semantics {
                    contentDescription = "Saving to $name" + if (flag == SyncFlag.FINE) "" else ". $status"
                    stateDescription = if (open) "Panel open" else "Panel closed"
                }
                .padding(start = 14.dp, end = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.size(10.dp).clip(CircleShape).background(tint ?: Hearth.Muted))
            Spacer(Modifier.width(8.dp))
            Text(name, color = Color.White, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 170.dp).clearAndSetSemantics {})
            Icon(Icons.Filled.ExpandLess, null, tint = Color.White, modifier = Modifier.padding(start = 2.dp).size(24.dp).graphicsLayer { rotationZ = turn })
        }
        if (flag != SyncFlag.FINE && !open) Box(
            Modifier.align(Alignment.TopEnd).offset(3.dp, (-3).dp).size(14.dp).clip(CircleShape).background(Hearth.Night).padding(2.5.dp).clip(CircleShape).background(flagColor(flag)),
        )
    }
}

/**
 * The folder panel: where the camera saves (and changing it), the way back to the everyday
 * folder, who can see a folder they made, and whether everything is sent. Small, above the chip,
 * never a band across the view. It closes on the chip, on a tap outside, or pulled down.
 */
@Composable
private fun FolderPanel(
    open: Boolean,
    state: CameraState,
    tint: Color?,
    flag: SyncFlag,
    onPick: () -> Unit,
    onBackToDefault: () -> Unit,
    onWho: () -> Unit,
    onClose: () -> Unit,
) {
    val still = reducedMotion()
    val low = TransformOrigin(0.5f, 1f)
    AnimatedVisibility(
        open,
        enter = if (still) fadeIn(tween(0)) else scaleIn(spring(0.72f, Spring.StiffnessMediumLow), initialScale = 0.86f, transformOrigin = low) + fadeIn(tween(120)),
        exit = if (still) fadeOut(tween(0)) else scaleOut(tween(Motion.EXIT, easing = Motion.Out), targetScale = 0.92f, transformOrigin = low) + fadeOut(tween(Motion.EXIT, easing = Motion.Out)),
    ) {
        val pull = remember { Animatable(0f) }
        val scope = rememberCoroutineScope()
        val shape = RoundedCornerShape(20.dp)
        Column(
            Modifier.padding(start = 24.dp, end = 24.dp, bottom = 8.dp).widthIn(max = 320.dp).fillMaxWidth()
                .graphicsLayer { translationY = pull.value; alpha = 1f - (pull.value / size.height.coerceAtLeast(1f)).coerceIn(0f, 0.6f) }
                .pointerInput(Unit) {
                    detectVerticalDragGestures(
                        onDragEnd = { if (pull.value > 40.dp.toPx()) onClose() else scope.launch { pull.animateTo(0f, spring(0.8f, Spring.StiffnessMedium)) } },
                        onDragCancel = { scope.launch { pull.animateTo(0f) } },
                    ) { change, dy -> change.consume(); scope.launch { pull.snapTo((pull.value + dy).coerceAtLeast(0f)) } }
                }
                .clip(shape).background(Hearth.CardStrong).border(1.dp, Hearth.Line, shape)
                .semantics { paneTitle = "Folder" }
                .padding(bottom = 6.dp),
        ) {
            // Pull down to close.
            Box(Modifier.align(Alignment.CenterHorizontally).padding(top = 8.dp, bottom = 2.dp).size(32.dp, 4.dp).clip(RoundedCornerShape(2.dp)).background(Color(0x55FFFFFF)))
            Row(
                Modifier.fillMaxWidth().heightIn(min = 56.dp).clickable(onClickLabel = "Change the folder", onClick = onPick).padding(horizontal = 16.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text("Saving to", color = Hearth.Muted, fontSize = 12.sp)
                    Text(state.current.name, color = tint ?: Hearth.Cream, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                Text("Change", color = Hearth.Brass, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            }
            if (tint != null) PanelRow(Icons.AutoMirrored.Filled.Undo, "Back to ${state.default.name}", Hearth.Text, onBackToDefault)
            if (state.current.mine) PanelRow(Icons.Filled.Group, "Who can see this", Hearth.Brass, onWho)
            if (state.status.isNotBlank()) Row(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp).semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.padding(horizontal = 6.dp).size(8.dp).clip(CircleShape).background(flagColor(flag)))
                Spacer(Modifier.width(12.dp))
                Text(state.status, color = if (flag == SyncFlag.FINE) Hearth.Muted else Hearth.Text, fontSize = 14.sp, lineHeight = 19.sp)
            }
        }
    }
}

@Composable
private fun PanelRow(icon: ImageVector, text: String, color: Color, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(onClick = onClick).padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, null, tint = color, modifier = Modifier.size(20.dp))
        Spacer(Modifier.width(12.dp))
        Text(text, color = color, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun TopButton(icon: ImageVector, label: String, onClick: () -> Unit) =
    IconButton(onClick, Modifier.size(48.dp)) { Icon(icon, label, tint = Color.White) }

@Composable
private fun Toggle(title: String, detail: String?, on: Boolean, set: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable { set(!on) }.padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(title, color = Hearth.Text, fontSize = 16.sp)
            detail?.let { Text(it, color = Hearth.Muted, fontSize = 13.sp) }
        }
        Switch(on, set, colors = SwitchDefaults.colors(checkedTrackColor = Hearth.Ember))
    }
}

/** Thirds, for lining things up. */
@Composable
private fun Grid() = Canvas(Modifier.fillMaxSize()) {
    val c = Color(0x66FFFFFF)
    for (i in 1..2) {
        drawLine(c, Offset(size.width * i / 3, 0f), Offset(size.width * i / 3, size.height), 1.dp.toPx())
        drawLine(c, Offset(0f, size.height * i / 3), Offset(size.width, size.height * i / 3), 1.dp.toPx())
    }
}

/** 1:1: what's outside the centre square is dimmed (it is cut from the saved photo). */
@Composable
private fun SquareMask() = Canvas(Modifier.fillMaxSize()) {
    val side = minOf(size.width, size.height)
    val top = (size.height - side) / 2
    val dim = Color(0xB3000000)
    drawRect(dim, Offset.Zero, androidx.compose.ui.geometry.Size(size.width, top))
    drawRect(dim, Offset(0f, top + side), androidx.compose.ui.geometry.Size(size.width, size.height - top - side))
}

/** Where focus went, with the brightness slider beside it; held, it says it is locked. */
@Composable
private fun FocusRing(at: Offset, locked: Boolean, exposure: Int, s: CameraSupport, ctl: CameraControls) {
    val ringPx = with(LocalDensity.current) { 72.dp.toPx() }
    Box(Modifier.offset { IntOffset((at.x - ringPx / 2).roundToInt(), (at.y - ringPx / 2).roundToInt()) }) {
        Box(Modifier.size(72.dp).border(2.dp, if (locked) Hearth.Brass else Color.White, RoundedCornerShape(16.dp)))
        if (locked) Text(
            "Focus and light locked", color = Color(0xFF1A0D05), fontSize = 12.sp,
            modifier = Modifier.offset(y = (-30).dp).clip(RoundedCornerShape(8.dp)).background(Hearth.Brass).padding(horizontal = 8.dp, vertical = 3.dp),
        )
        if (s.exposure.last > s.exposure.first) Slider(
            exposure.toFloat(), { ctl.exposure(it.roundToInt()) },
            valueRange = s.exposure.first.toFloat()..s.exposure.last.toFloat(),
            modifier = Modifier.offset(x = 84.dp, y = 16.dp).width(140.dp).semantics { contentDescription = "Brightness" },
            colors = SliderDefaults.colors(thumbColor = Hearth.Brass, activeTrackColor = Hearth.Brass),
        )
    }
}

/** The +: a name, then the camera saves there. Shared with the same people as [from]. */
@Composable
fun NewFolderDialog(from: String, make: suspend (String) -> String?, onClose: () -> Unit) {
    var name by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    AlertDialog(
        onDismissRequest = { if (!busy) onClose() },
        containerColor = Hearth.CardStrong,
        title = { Text("New folder", color = Hearth.Cream) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedTextField(
                    name, { name = it.take(60); error = null }, Modifier.fillMaxWidth(), singleLine = true,
                    placeholder = { Text("Beach day") },
                    shape = RoundedCornerShape(14.dp),
                    colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = Hearth.Ember, unfocusedBorderColor = Hearth.Line),
                )
                Text("Shared with the same people as $from. You can change that after.", color = Hearth.Muted, fontSize = 13.sp)
                error?.let { Text(it, color = Hearth.Brass, fontSize = 13.sp) }
            }
        },
        confirmButton = {
            TextButton(
                {
                    busy = true
                    scope.launch {
                        val problem = make(name.trim())
                        busy = false
                        if (problem == null) onClose() else error = problem
                    }
                },
                enabled = name.isNotBlank() && !busy,
            ) { SwapText(if (busy) "Making..." else "Make it", Hearth.Ember) }
        },
        dismissButton = { TextButton(onClose, enabled = !busy) { Text("Cancel", color = Hearth.Muted) } },
    )
}

@Composable
private fun Banner(text: String, action: String, onAction: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Hearth.CardStrong).border(1.dp, Hearth.Line, RoundedCornerShape(16.dp)).padding(start = 14.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(text, color = Hearth.Text, fontSize = 14.sp, lineHeight = 19.sp, modifier = Modifier.weight(1f).padding(vertical = 6.dp))
        TextButton(onAction) { Text(action, color = Hearth.Brass, fontWeight = FontWeight.SemiBold) }
    }
}

/** The shutter: presses in; held in Photo, a burst (the count shows). */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun Shutter(video: Boolean, recording: Boolean, burst: Int, onClick: () -> Unit, onHold: (Boolean) -> Unit) {
    val press = remember { MutableInteractionSource() }
    val pressed by press.collectIsPressedAsState()
    val still = reducedMotion()
    val squeeze by animateFloatAsState(if (pressed && !still) 0.9f else 1f, tween(if (pressed) 90 else 160, easing = Motion.In), label = "shutter")
    LaunchedEffect(pressed) { if (!pressed && burst > 0) onHold(false) }
    Box(
        Modifier.size(78.dp).scale(squeeze).clip(CircleShape).border(4.dp, Color.White, CircleShape)
            .combinedClickable(interactionSource = press, indication = null, onClick = onClick, onLongClick = { if (!video) onHold(true) })
            .semantics { contentDescription = if (video) (if (recording) "Stop recording" else "Start recording") else "Take a photo. Hold for a burst" },
        contentAlignment = Alignment.Center,
    ) {
        val inner = when {
            recording -> Modifier.size(28.dp).clip(RoundedCornerShape(6.dp)).background(Hearth.EmberDeep)
            video -> Modifier.size(60.dp).clip(CircleShape).background(Hearth.EmberDeep)
            else -> Modifier.size(62.dp).clip(CircleShape).background(Color.White)
        }
        Box(inner)
        if (burst > 0) Text("$burst", color = Color(0xFF1A0D05), fontSize = 20.sp, fontWeight = FontWeight.Bold)
    }
}
