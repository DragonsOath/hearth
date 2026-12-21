package com.dragonsoath.hearthcamera.ui

import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Context
import android.provider.MediaStore
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.video.MediaStoreOutputOptions
import androidx.camera.video.Recording
import androidx.camera.video.VideoRecordEvent
import androidx.camera.view.CameraController
import androidx.camera.view.LifecycleCameraController
import androidx.camera.view.PreviewView
import androidx.camera.view.video.AudioConfig
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Undo
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Cameraswitch
import androidx.compose.material.icons.filled.PhotoLibrary
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import com.dragonsoath.hearthcamera.Folder
import com.dragonsoath.hearthcamera.Permissions
import com.dragonsoath.hearthcamera.core.PhoneFolders
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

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
)

private fun values(folder: Folder, video: Boolean): ContentValues {
    val stamp = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())
    return ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, if (video) "VID_$stamp.mp4" else "IMG_$stamp.jpg")
        put(MediaStore.MediaColumns.MIME_TYPE, if (video) "video/mp4" else "image/jpeg")
        put(MediaStore.MediaColumns.RELATIVE_PATH, PhoneFolders.relativePath(folder.phoneName))
    }
}

@SuppressLint("MissingPermission")
@Composable
fun CameraScreen(state: CameraState, act: CameraActions) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val controller = remember {
        LifecycleCameraController(context).apply {
            setEnabledUseCases(CameraController.IMAGE_CAPTURE or CameraController.VIDEO_CAPTURE)
            imageCaptureMode = ImageCapture.CAPTURE_MODE_MINIMIZE_LATENCY
        }
    }
    DisposableEffect(owner) {
        controller.bindToLifecycle(owner)
        onDispose { controller.unbind() }
    }
    var video by remember { mutableStateOf(false) }
    var recording by remember { mutableStateOf<Recording?>(null) }
    var flash by remember { mutableStateOf(false) }
    CameraLayout(
        state, act,
        preview = { AndroidView({ PreviewView(it).apply { this.controller = controller; scaleType = PreviewView.ScaleType.FILL_CENTER } }, Modifier.fillMaxSize()) },
        video = video,
        setVideo = { video = it },
        recording = recording != null,
        flash = flash,
        onShoot = {
            val folder = state.current
            if (!video) {
                val out = ImageCapture.OutputFileOptions.Builder(context.contentResolver, MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values(folder, false)).build()
                flash = true
                controller.takePicture(out, ContextCompat.getMainExecutor(context), object : ImageCapture.OnImageSavedCallback {
                    override fun onImageSaved(r: ImageCapture.OutputFileResults) { flash = false; act.saved(folder) }
                    override fun onError(e: ImageCaptureException) { flash = false }
                })
            } else if (recording == null) {
                val out = MediaStoreOutputOptions.Builder(context.contentResolver, MediaStore.Video.Media.EXTERNAL_CONTENT_URI).setContentValues(values(folder, true)).build()
                recording = controller.startRecording(out, AudioConfig.create(Permissions.microphone(context)), ContextCompat.getMainExecutor(context)) { e ->
                    if (e is VideoRecordEvent.Finalize) {
                        recording = null
                        if (!e.hasError()) act.saved(folder)
                    }
                }
            } else {
                recording?.stop()
            }
        },
        onFlip = {
            controller.cameraSelector = if (controller.cameraSelector == CameraSelector.DEFAULT_BACK_CAMERA) CameraSelector.DEFAULT_FRONT_CAMERA else CameraSelector.DEFAULT_BACK_CAMERA
        },
    )
}

/** The camera's controls over any preview: drawn on the computer for screenshots too. */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun CameraLayout(
    state: CameraState,
    act: CameraActions,
    preview: @Composable () -> Unit,
    video: Boolean,
    setVideo: (Boolean) -> Unit,
    recording: Boolean,
    flash: Boolean,
    onShoot: () -> Unit,
    onFlip: () -> Unit,
) {
    var picking by remember { mutableStateOf(false) }
    var naming by remember { mutableStateOf(false) }
    var askDone by remember { mutableStateOf(false) }
    val inEvent = !state.current.isDefault
    val tint = Hearth.tint(state.current.color)
    val pulse = remember { Animatable(1f) }
    LaunchedEffect(state.pulse) {
        if (state.pulse) {
            pulse.animateTo(1.12f, tween(260))
            pulse.animateTo(1f, tween(420))
        }
    }

    Box(Modifier.fillMaxSize().background(Color.Black)) {
        preview()
        if (flash) Box(Modifier.fillMaxSize().background(Color.White.copy(alpha = 0.35f)))

        // Notes, a waiting question, and updates: quiet cards at the top, never pop-ups.
        Column(Modifier.statusBarsPadding().padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            for (note in state.notes) Banner(note, "OK") { act.dismissNote(note) }
            for ((albumId, n) in state.held) {
                val f = state.active.firstOrNull { it.albumId == albumId }?.name ?: "a folder"
                Banner("$n left the $f folder on this phone. Remove them from the vault too? Or put them back to keep them shared.", "Remove") { act.removeHeld(albumId) }
            }
            state.update?.let { Banner("A new Hearth Camera ($it) is ready.", "Get it", act.getUpdate) }
        }

        Column(
            Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(Color(0x99000000)).navigationBarsPadding().padding(top = 14.dp, bottom = 18.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            // Saving to: <folder>  ↩ <default>, always above the shutter.
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.scale(pulse.value)) {
                Row(
                    Modifier.clip(RoundedCornerShape(20.dp))
                        .background(if (inEvent) tint.copy(alpha = 0.22f) else Color(0x33FFFFFF))
                        .border(1.dp, if (inEvent) tint else Color(0x55FFFFFF), RoundedCornerShape(20.dp))
                        .clickable { picking = true }
                        .padding(horizontal = 14.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("Saving to: ", color = Hearth.Muted, fontSize = 14.sp)
                    Text(state.current.name, color = if (inEvent) tint else Color.White, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 180.dp))
                }
                if (inEvent) {
                    Spacer(Modifier.width(8.dp))
                    Row(
                        Modifier.clip(RoundedCornerShape(20.dp)).background(Color(0x33FFFFFF)).clickable { askDone = true }.padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.AutoMirrored.Filled.Undo, "Back to ${state.default.name}", tint = Color.White, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                        Text(state.default.name, color = Color.White, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 110.dp))
                    }
                }
            }
            if (state.current.mine) Text(
                "Who can see this",
                color = Hearth.Brass, fontSize = 13.sp, fontWeight = FontWeight.SemiBold,
                modifier = Modifier.padding(top = 6.dp).clip(RoundedCornerShape(8.dp)).clickable { act.whoCanSee(state.current) }.padding(horizontal = 8.dp, vertical = 4.dp),
            )
            if (state.status.isNotBlank()) Text(state.status, color = Hearth.Muted, fontSize = 12.sp, modifier = Modifier.padding(top = 6.dp))
            Spacer(Modifier.height(14.dp))
            Row(Modifier.fillMaxWidth().padding(horizontal = 28.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                IconButton({ act.openFolder(state.current) }, Modifier.size(52.dp).clip(CircleShape).background(Color(0x33FFFFFF))) {
                    Icon(Icons.Filled.PhotoLibrary, "See ${state.current.name}", tint = Color.White)
                }
                Shutter(video, recording, onShoot)
                IconButton(onFlip, Modifier.size(52.dp).clip(CircleShape).background(Color(0x33FFFFFF))) {
                    Icon(Icons.Filled.Cameraswitch, "Switch camera", tint = Color.White)
                }
            }
            Spacer(Modifier.height(12.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(22.dp)) {
                Mode("Photo", !video, !recording) { setVideo(false) }
                Mode("Video", video, !recording) { setVideo(true) }
            }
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
            ) { Text(if (busy) "Making..." else "Make it", color = Hearth.Ember) }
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

@Composable
private fun Shutter(video: Boolean, recording: Boolean, onClick: () -> Unit) {
    Box(Modifier.size(78.dp).clip(CircleShape).border(4.dp, Color.White, CircleShape).clickable(onClick = onClick), contentAlignment = Alignment.Center) {
        val inner = when {
            recording -> Modifier.size(28.dp).clip(RoundedCornerShape(6.dp)).background(Hearth.EmberDeep)
            video -> Modifier.size(60.dp).clip(CircleShape).background(Hearth.EmberDeep)
            else -> Modifier.size(62.dp).clip(CircleShape).background(Color.White)
        }
        Box(inner)
    }
}

@Composable
private fun Mode(label: String, on: Boolean, enabled: Boolean, onClick: () -> Unit) {
    Text(
        label.uppercase(), color = if (on) Hearth.Brass else Color(0xAAFFFFFF), fontSize = 13.sp, letterSpacing = 1.5.sp,
        fontWeight = if (on) FontWeight.Bold else FontWeight.Normal,
        modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable(enabled = enabled, onClick = onClick).padding(horizontal = 8.dp, vertical = 4.dp),
    )
}

