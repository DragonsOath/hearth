package com.dragonsoath.hearthcamera.ui

import android.net.Uri
import android.widget.MediaController
import android.widget.VideoView
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.Comment
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Share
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
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import com.dragonsoath.hearthcamera.core.Activity
import com.dragonsoath.hearthcamera.core.Gallery
import com.dragonsoath.hearthcamera.core.RemoteAsset
import com.dragonsoath.hearthcamera.core.Viewer
import kotlinx.coroutines.launch
import java.time.LocalDate

/** What the full-screen viewer does, through the person's own key. */
data class ViewerActions(
    val activity: suspend (assetId: String) -> List<Activity>,
    val like: suspend (assetId: String) -> Activity,
    val remove: suspend (activityId: String) -> Unit,
    val comment: suspend (assetId: String, text: String) -> Activity,
    val save: suspend (RemoteAsset) -> Unit,
    val share: suspend (RemoteAsset) -> Unit,
    /** Their own photos only: like taking it out of the phone folder (gone for everyone). */
    val delete: suspend (RemoteAsset) -> Unit,
    /** A video's address and the header that carries the person's key (never logged). */
    val video: (RemoteAsset) -> Pair<String, Map<String, String>>,
)

/** The height of the viewer's bar of actions (like, comments, save, share, delete). */
private val ViewerBar = 64.dp

/** Full screen: swipe between them, pinch or double-tap to zoom, videos play; who shared it, and when. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PhotoViewer(
    items: List<RemoteAsset>,
    start: Int,
    people: Map<String, String>,
    me: String,
    activityOn: Boolean,
    pictures: Pictures,
    act: ViewerActions,
    onBack: () -> Unit,
    today: LocalDate = LocalDate.now(),
    /** The camera button: where it saves, and what it does. */
    cameraSaving: String = "",
    onCamera: () -> Unit = {},
) {
    val pager = rememberPagerState(initialPage = start.coerceIn(0, (items.size - 1).coerceAtLeast(0))) { items.size }
    val scope = rememberCoroutineScope()
    val toasts = remember { Toasts() }
    var zoomed by remember { mutableStateOf(false) }
    var comments by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf<RemoteAsset?>(null) }
    var saving by remember { mutableStateOf<String?>(null) }
    var saved by remember { mutableStateOf<String?>(null) }
    var noActivity by remember { mutableStateOf(!activityOn) }
    // Likes and comments for the photo on screen.
    val current = items.getOrNull(pager.currentPage)
    var activity by remember { mutableStateOf<List<Activity>>(emptyList()) }
    LaunchedEffect(current?.id, noActivity) {
        activity = emptyList()
        if (current != null && !noActivity) activity = runCatching { act.activity(current.id) }
            .onFailure { if (it is Viewer.NoActivity) noActivity = true }.getOrDefault(emptyList())
    }
    val myLike = activity.firstOrNull { it.like && it.userId == me }
    val likes = activity.count { it.like }
    val said = activity.filter { !it.like }

    Box(Modifier.fillMaxSize().background(Color.Black)) {
        HorizontalPager(pager, Modifier.fillMaxSize(), userScrollEnabled = !zoomed, key = { items[it].id }) { page ->
            val a = items[page]
            if (a.video) VideoPage(a, act, pictures, page == pager.currentPage)
            else ZoomablePhoto(a, pictures) { zoomed = it }
        }
        // Who shared it, and when.
        if (current != null) Row(
            Modifier.fillMaxWidth().background(Color(0x99000000)).statusBarsPadding().padding(4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onBack, Modifier.size(48.dp)) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back", tint = Color.White) }
            Avatar(current.ownerId, people[current.ownerId] ?: if (current.ownerId == me) "You" else "?", pictures, 32)
            Spacer(Modifier.width(10.dp))
            Text(Gallery.sharedBy(current, people, me, today), color = Color.White, fontSize = 14.sp, modifier = Modifier.weight(1f))
        }
        // Like, comments, save, share, delete (own).
        if (current != null) Row(
            Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(Color(0x99000000)).navigationBarsPadding().padding(horizontal = 8.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.SpaceEvenly,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (!noActivity) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    LikeButton(myLike != null, likes, {
                        scope.launch {
                            runCatching {
                                if (myLike != null) { act.remove(myLike.id); activity = activity - myLike }
                                else activity = activity + act.like(current.id)
                            }.onFailure { e -> if (e is Viewer.NoActivity) noActivity = true; toasts.show(e.message ?: "That didn't work just now.", scope) }
                        }
                    })
                    if (likes > 0) Text("$likes", color = Color.White, fontSize = 14.sp)
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    IconButton({ comments = true }, Modifier.size(56.dp)) { Icon(Icons.AutoMirrored.Outlined.Comment, "Comments", tint = Color.White, modifier = Modifier.size(26.dp)) }
                    if (said.isNotEmpty()) Text("${said.size}", color = Color.White, fontSize = 14.sp)
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconButton({
                    if (saving == null) scope.launch {
                        saving = current.id
                        runCatching { act.save(current) }
                            .onSuccess { saved = current.id; toasts.show("Saved to your phone, in Pictures", scope) }
                            .onFailure { toasts.show(it.message ?: "Couldn't save it just now.", scope) }
                        saving = null
                    }
                }, Modifier.size(56.dp)) {
                    if (saved == current.id) SuccessCheck(Modifier.size(26.dp))
                    else Icon(Icons.Filled.Download, if (saving == current.id) "Saving" else "Save to my phone", tint = Color.White, modifier = Modifier.size(26.dp))
                }
            }
            IconButton({ scope.launch { runCatching { act.share(current) }.onFailure { toasts.show(it.message ?: "Couldn't share it just now.", scope) } } }, Modifier.size(56.dp)) {
                Icon(Icons.Filled.Share, "Share", tint = Color.White, modifier = Modifier.size(26.dp))
            }
            if (current.ownerId == me) IconButton({ deleting = current }, Modifier.size(56.dp)) {
                Icon(Icons.Filled.DeleteOutline, "Delete", tint = Color.White, modifier = Modifier.size(26.dp))
            }
        }
        if (noActivity && activityOn) Text(
            "Likes and comments need a new invite on this phone.",
            color = Hearth.Muted, fontSize = 12.sp,
            modifier = Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 68.dp),
        )
        // Over the bar of actions, in the same corner as on every other screen.
        CameraButton(cameraSaving, onCamera, lift = ViewerBar)
        ToastHost(toasts, bottom = ViewerBar + 100.dp)
    }

    if (comments && current != null) ModalBottomSheet({ comments = false }, containerColor = Hearth.CardStrong) {
        var text by remember { mutableStateOf("") }
        var sending by remember { mutableStateOf(false) }
        Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp).imePadding()) {
            Text("Comments", color = Hearth.Cream, fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
            LazyColumn(Modifier.fillMaxWidth().heightIn(max = 360.dp)) {
                items(said, key = { it.id }) { c ->
                    Row(Modifier.padding(vertical = 8.dp)) {
                        Avatar(c.userId, c.name, pictures, 32)
                        Spacer(Modifier.width(10.dp))
                        Column(Modifier.weight(1f)) {
                            Text(if (c.userId == me) "You" else c.name, color = Hearth.Text, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                            Text(c.comment.orEmpty(), color = Hearth.Text, fontSize = 15.sp)
                        }
                        if (c.userId == me) TextButton({ scope.launch { runCatching { act.remove(c.id) }.onSuccess { activity = activity - c } } }) { Text("Remove", color = Hearth.Muted, fontSize = 13.sp) }
                    }
                }
                if (said.isEmpty()) item { Text("No comments yet. Say something nice.", color = Hearth.Muted, fontSize = 14.sp, modifier = Modifier.padding(vertical = 12.dp)) }
            }
            Row(Modifier.fillMaxWidth().padding(vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(
                    text, { text = it.take(1000) }, Modifier.weight(1f),
                    placeholder = { Text("Add a comment") }, maxLines = 4, shape = RoundedCornerShape(14.dp),
                    colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = Hearth.Ember, unfocusedBorderColor = Hearth.Line),
                )
                Spacer(Modifier.width(8.dp))
                TextButton(
                    {
                        sending = true
                        scope.launch {
                            runCatching { act.comment(current.id, text) }
                                .onSuccess { activity = activity + it; text = "" }
                                .onFailure { toasts.show(it.message ?: "Couldn't send it just now.", scope) }
                            sending = false
                        }
                    },
                    enabled = text.isNotBlank() && !sending,
                ) { SwapText(if (sending) "Sending..." else "Send", Hearth.Ember) }
            }
        }
    }

    deleting?.let { a ->
        AlertDialog(
            onDismissRequest = { deleting = null },
            containerColor = Hearth.CardStrong,
            title = { Text("Delete this ${if (a.video) "video" else "photo"}?", color = Hearth.Cream) },
            text = { Text("It's removed from the folder for everyone, like taking it out of the folder on your phone. Android asks before your phone's copy goes.", color = Hearth.Muted) },
            confirmButton = {
                TextButton({
                    deleting = null
                    scope.launch { runCatching { act.delete(a) }.onFailure { toasts.show(it.message ?: "Couldn't delete it just now.", scope) } }
                }) { Text("Delete", color = Hearth.Ember) }
            },
            dismissButton = { TextButton({ deleting = null }) { Text("Keep", color = Hearth.Muted) } },
        )
    }
}

@Composable
private fun ZoomablePhoto(a: RemoteAsset, pictures: Pictures, onZoom: (Boolean) -> Unit) {
    val small = rememberPicture(pictures, a.id)
    val big = rememberPicture(pictures, a.id, preview = true)
    var scale by remember(a.id) { mutableFloatStateOf(1f) }
    var offset by remember(a.id) { mutableStateOf(Offset.Zero) }
    Box(
        Modifier.fillMaxSize()
            .pointerInput(a.id) {
                detectTapGestures(onDoubleTap = { tap ->
                    if (scale > 1f) { scale = 1f; offset = Offset.Zero } else { scale = 2.5f; offset = (Offset(size.width / 2f, size.height / 2f) - tap) * 1.5f }
                    onZoom(scale > 1f)
                })
            }
            .pointerInput(a.id) {
                detectTransformGestures { _, pan, zoom, _ ->
                    scale = (scale * zoom).coerceIn(1f, 5f)
                    offset = if (scale == 1f) Offset.Zero else offset + pan
                    onZoom(scale > 1f)
                }
            },
        contentAlignment = Alignment.Center,
    ) {
        (big ?: small)?.let {
            Image(it, "Photo", Modifier.fillMaxSize().graphicsLayer { scaleX = scale; scaleY = scale; translationX = offset.x; translationY = offset.y }, contentScale = ContentScale.Fit)
        }
    }
}

@Composable
private fun VideoPage(a: RemoteAsset, act: ViewerActions, pictures: Pictures, onScreen: Boolean) {
    val poster = rememberPicture(pictures, a.id, preview = true)
    var playing by remember(a.id) { mutableStateOf(false) }
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        if (playing && onScreen) {
            val (url, headers) = remember(a.id) { act.video(a) }
            AndroidView({ ctx ->
                VideoView(ctx).apply {
                    setMediaController(MediaController(ctx).also { it.setAnchorView(this) })
                    setVideoURI(Uri.parse(url), headers)
                    setOnPreparedListener { start() }
                }
            }, Modifier.fillMaxSize(), onRelease = { it.stopPlayback() })
        } else {
            poster?.let { Image(it, null, Modifier.fillMaxSize(), contentScale = ContentScale.Fit) }
            IconButton({ playing = true }, Modifier.size(84.dp).clip(RoundedCornerShape(42.dp)).background(Color(0x99000000))) {
                Icon(Icons.Filled.PlayArrow, "Play video", tint = Color.White, modifier = Modifier.size(48.dp))
            }
        }
    }
}
