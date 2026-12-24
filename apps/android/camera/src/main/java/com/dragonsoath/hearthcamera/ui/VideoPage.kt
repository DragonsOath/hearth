package com.dragonsoath.hearthcamera.ui

import android.content.Context
import android.view.TextureView
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.VolumeOff
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Replay
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.Tracks
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import com.dragonsoath.hearthcamera.core.PlayProblem
import com.dragonsoath.hearthcamera.core.Playback
import com.dragonsoath.hearthcamera.core.RemoteAsset
import com.dragonsoath.hearthcamera.core.VideoSource
import kotlinx.coroutines.delay

/** A video as it is right now, for the screen (drawn on the computer for screenshots too). */
data class VideoUi(
    /** Asked for, and nothing to show yet (or it stopped to load more). */
    val loading: Boolean = true,
    val playing: Boolean = false,
    val ended: Boolean = false,
    /** The first picture of the video has been drawn, so the still can go. */
    val showing: Boolean = false,
    val position: Long = 0,
    val duration: Long = 0,
    /** Width over height, once the video says. */
    val ratio: Float? = null,
    val problem: PlayProblem? = null,
    val controls: Boolean = true,
    /** The file has no sound track (recorded without the microphone): said beside the controls. */
    val silent: Boolean = false,
)

/**
 * A video in the viewer: its still with a play button, then the video itself, straight from the
 * vault. Loading shows as loading and a problem says what it is with a way to try again; it is
 * never just a black screen.
 */
@Composable
internal fun VideoPage(a: RemoteAsset, act: ViewerActions, pictures: Pictures, onScreen: Boolean) {
    val poster = rememberPicture(pictures, a.id, preview = true)
    var wanted by remember(a.id) { mutableStateOf(false) }
    var attempt by remember(a.id) { mutableIntStateOf(0) }
    // Swiped away: it stops, and coming back shows the still again.
    LaunchedEffect(onScreen) { if (!onScreen) wanted = false }
    if (wanted && onScreen) key(attempt) { VideoPlayer(remember(a.id) { act.video(a) }, poster) { attempt++ } }
    else Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        poster?.let { Image(it, null, Modifier.fillMaxSize(), contentScale = ContentScale.Fit) }
        IconButton({ wanted = true }, Modifier.size(84.dp).clip(CircleShape).background(Color(0x99000000))) {
            Icon(Icons.Filled.PlayArrow, "Play video", tint = Color.White, modifier = Modifier.size(48.dp))
        }
    }
}

/** The player for one video. It loads whether or not its picture is on screen yet, and says when it can't. */
@Composable
private fun VideoPlayer(src: VideoSource, poster: ImageBitmap?, onRetry: () -> Unit) {
    val context = LocalContext.current
    val view = LocalView.current
    val player = remember { videoPlayer(context, src) }
    var ui by remember { mutableStateOf(VideoUi()) }
    var held by remember { mutableStateOf(false) }

    DisposableEffect(player) {
        val listener = object : Player.Listener {
            override fun onVideoSizeChanged(size: VideoSize) {
                if (size.width > 0 && size.height > 0) ui = ui.copy(ratio = size.width * size.pixelWidthHeightRatio / size.height)
            }
            override fun onRenderedFirstFrame() { ui = ui.copy(showing = true) }
            override fun onTracksChanged(tracks: Tracks) {
                ui = ui.copy(silent = Playback.silent(tracks.groups.map { it.type == C.TRACK_TYPE_AUDIO }))
            }
            override fun onPlaybackStateChanged(state: Int) {
                ui = ui.copy(
                    loading = state == Player.STATE_BUFFERING || state == Player.STATE_IDLE && ui.problem == null,
                    ended = state == Player.STATE_ENDED,
                    duration = player.duration.takeIf { it > 0 } ?: ui.duration,
                    controls = ui.controls || state == Player.STATE_ENDED,
                )
            }
            override fun onIsPlayingChanged(isPlaying: Boolean) { ui = ui.copy(playing = isPlaying, position = player.currentPosition) }
            override fun onPlayerError(error: PlaybackException) {
                ui = ui.copy(problem = Playback.problem(Playback.fault(httpStatus(error), error.errorCode)), loading = false, playing = false)
            }
        }
        player.addListener(listener)
        onDispose {
            player.removeListener(listener)
            player.release()
            view.keepScreenOn = false
        }
    }
    // Leaving the app pauses it; the screen stays awake only while it plays.
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { player.pause() }
    LaunchedEffect(ui.playing) {
        view.keepScreenOn = ui.playing
        while (ui.playing) {
            if (!held) ui = ui.copy(position = player.currentPosition)
            delay(200)
        }
    }
    // The controls step back while it plays; a tap brings them back.
    LaunchedEffect(ui.playing, ui.controls, held) {
        if (ui.playing && ui.controls && !held) {
            delay(3000)
            ui = ui.copy(controls = false)
        }
    }

    VideoStage(
        ui, poster,
        onToggle = {
            when {
                ui.ended -> { player.seekTo(0); player.play() }
                player.isPlaying -> player.pause()
                else -> player.play()
            }
        },
        onSeek = { ms, done ->
            held = !done
            ui = ui.copy(position = ms)
            if (done) player.seekTo(ms)
        },
        onRetry = onRetry,
        onTap = { ui = ui.copy(controls = !ui.controls) },
    ) {
        // A TextureView, not a SurfaceView: it has its picture ready on its first draw, and it
        // moves with the page when photos are swiped.
        AndroidView(
            { TextureView(it).also(player::setVideoTextureView) },
            Modifier.fillMaxSize(),
            onRelease = { player.clearVideoTextureView(it) },
        )
    }
}

/** The video's screen over any picture source: drawn on the computer for screenshots too. */
@Composable
fun VideoStage(
    ui: VideoUi,
    poster: ImageBitmap?,
    onToggle: () -> Unit,
    onSeek: (ms: Long, done: Boolean) -> Unit,
    onRetry: () -> Unit,
    onTap: () -> Unit,
    surface: @Composable () -> Unit,
) {
    val still = reducedMotion()
    val fade = if (still) 0 else Motion.SWAP
    var slow by remember { mutableStateOf(false) }
    LaunchedEffect(ui.loading) {
        slow = false
        if (ui.loading) { delay(8000); slow = true }
    }
    BoxWithConstraints(
        Modifier.fillMaxSize().clickable(remember { MutableInteractionSource() }, indication = null, onClickLabel = "Show or hide the video's controls", onClick = onTap),
        contentAlignment = Alignment.Center,
    ) {
        val ratio = ui.ratio ?: (16f / 9f)
        val wide = maxWidth / maxHeight > ratio
        Box(if (wide) Modifier.fillMaxHeight().aspectRatio(ratio, matchHeightConstraintsFirst = true) else Modifier.fillMaxWidth().aspectRatio(ratio)) { surface() }
        // The still stays until the video has a picture of its own to show.
        if (!ui.showing) {
            Box(Modifier.fillMaxSize().background(Color.Black))
            poster?.let { Image(it, null, Modifier.fillMaxSize(), contentScale = ContentScale.Fit) }
        }
        val problem = ui.problem
        when {
            problem != null -> Column(
                Modifier.padding(24.dp).widthIn(max = 340.dp).clip(RoundedCornerShape(16.dp)).background(Hearth.CardStrong)
                    .border(1.dp, Hearth.Line, RoundedCornerShape(16.dp)).padding(start = 18.dp, end = 18.dp, top = 16.dp, bottom = 6.dp)
                    .semantics { liveRegion = LiveRegionMode.Polite },
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(problem.message, color = Hearth.Text, fontSize = 15.sp, lineHeight = 21.sp, textAlign = TextAlign.Center)
                if (problem.retry) TextButton(onRetry) { Text("Try again", color = Hearth.Brass, fontWeight = FontWeight.SemiBold) }
                else Box(Modifier.size(10.dp))
            }
            ui.loading -> Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Box(Modifier.size(84.dp).clip(CircleShape).background(Color(0x99000000)).semantics { contentDescription = "Loading the video" }, contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(Modifier.size(40.dp), color = Hearth.Ember, trackColor = Color(0x33FFFFFF), strokeWidth = 3.dp)
                }
                if (slow) Text(
                    "Still loading. Long videos take a moment.", color = Color.White, fontSize = 14.sp,
                    modifier = Modifier.padding(top = 12.dp).clip(RoundedCornerShape(12.dp)).background(Color(0x99000000)).padding(horizontal = 12.dp, vertical = 6.dp)
                        .semantics { liveRegion = LiveRegionMode.Polite },
                )
            }
            else -> AnimatedVisibility(ui.controls, enter = fadeIn(tween(fade)), exit = fadeOut(tween(fade * 3 / 4))) {
                IconButton(onToggle, Modifier.size(84.dp).clip(CircleShape).background(Color(0x99000000))) {
                    Crossfade(if (ui.ended) 2 else if (ui.playing) 1 else 0, animationSpec = tween(fade), label = "play") { state ->
                        when (state) {
                            2 -> Icon(Icons.Filled.Replay, "Play again", tint = Color.White, modifier = Modifier.size(44.dp))
                            1 -> Icon(Icons.Filled.Pause, "Pause", tint = Color.White, modifier = Modifier.size(48.dp))
                            else -> Icon(Icons.Filled.PlayArrow, "Play", tint = Color.White, modifier = Modifier.size(48.dp))
                        }
                    }
                }
            }
        }
        // Where it is in the video: above the viewer's bar, clear of the camera button.
        AnimatedVisibility(
            ui.controls && problem == null && ui.duration > 0,
            Modifier.align(Alignment.BottomStart).navigationBarsPadding().padding(start = 12.dp, end = 100.dp, bottom = ViewerBar + 12.dp),
            enter = fadeIn(tween(fade)), exit = fadeOut(tween(fade * 3 / 4)),
        ) {
            Column {
            if (ui.silent) Row(
                Modifier.padding(bottom = 8.dp).clip(RoundedCornerShape(16.dp)).background(Color(0x99000000)).padding(horizontal = 12.dp, vertical = 7.dp)
                    .semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.AutoMirrored.Filled.VolumeOff, null, tint = Hearth.Brass, modifier = Modifier.size(16.dp))
                Text("Recorded without sound", color = Color.White, fontSize = 13.sp, modifier = Modifier.padding(start = 8.dp))
            }
            Row(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(24.dp)).background(Color(0x99000000)).padding(horizontal = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(Playback.clock(ui.position), color = Color.White, fontSize = 13.sp)
                Slider(
                    ui.position.coerceIn(0, ui.duration).toFloat(),
                    { onSeek(it.toLong(), false) },
                    Modifier.weight(1f).padding(horizontal = 10.dp).semantics {
                        contentDescription = "Place in the video"
                        stateDescription = "${Playback.clock(ui.position)} of ${Playback.clock(ui.duration)}"
                    },
                    valueRange = 0f..ui.duration.toFloat(),
                    onValueChangeFinished = { onSeek(ui.position, true) },
                    colors = SliderDefaults.colors(thumbColor = Hearth.Brass, activeTrackColor = Hearth.Ember, inactiveTrackColor = Color(0x55FFFFFF)),
                )
                Text(Playback.clock(ui.duration), color = Color.White, fontSize = 13.sp)
            }
            }
        }
    }
}

/**
 * The vault's video over https, every request carrying the person's key (the same header the
 * pictures use). The key is never put in the address, and nothing here logs a header.
 */
@androidx.annotation.OptIn(UnstableApi::class)
private fun videoPlayer(context: Context, src: VideoSource): ExoPlayer {
    val http = DefaultHttpDataSource.Factory()
        .setUserAgent("HearthCamera")
        .setDefaultRequestProperties(src.headers)
        .setConnectTimeoutMs(15_000)
        .setReadTimeoutMs(30_000)
    return ExoPlayer.Builder(context)
        .setMediaSourceFactory(DefaultMediaSourceFactory(context).setDataSourceFactory(http))
        .build()
        .apply {
            setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build(), true)
            setMediaItem(MediaItem.fromUri(src.url))
            playWhenReady = true
            prepare()
        }
}

/** The vault's HTTP answer behind a player error, when there was one. */
@androidx.annotation.OptIn(UnstableApi::class)
private fun httpStatus(error: Throwable): Int? {
    var cause: Throwable? = error
    while (cause != null) {
        if (cause is HttpDataSource.InvalidResponseCodeException) return cause.responseCode
        cause = cause.cause
    }
    return null
}
