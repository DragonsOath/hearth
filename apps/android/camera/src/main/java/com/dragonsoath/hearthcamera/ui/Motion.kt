package com.dragonsoath.hearthcamera.ui

import android.provider.Settings
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathMeasure
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * The owner's motion palette (high-craft-motion), in Compose: each one explains a change. Arrive
 * with ease-out, leave with ease-in and a little quicker; only transform and opacity; and with
 * the phone's animations off, a plain change instead.
 */
object Motion {
    val In = CubicBezierEasing(0.2f, 0.8f, 0.2f, 1f)
    val Out = CubicBezierEasing(0.4f, 0f, 1f, 1f)
    const val SWAP = 180
    const val ENTER = 260
    const val EXIT = 190
}

/** The phone's "Remove animations" setting (animator duration scale 0). */
@Composable
fun reducedMotion(): Boolean {
    val context = LocalContext.current
    return remember {
        runCatching { Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f }.getOrDefault(false)
    }
}

/** A label that moves through states (Save to my phone, Saving..., Saved): the new one rises in. */
@Composable
fun SwapText(text: String, color: Color = Hearth.Text, size: Int = 15, modifier: Modifier = Modifier) {
    val still = reducedMotion()
    AnimatedContent(
        text,
        modifier.semantics { liveRegion = LiveRegionMode.Polite },
        transitionSpec = {
            if (still) fadeIn(tween(0)) togetherWith fadeOut(tween(0))
            else (slideInVertically(tween(Motion.SWAP, easing = Motion.In)) { it / 2 } + fadeIn(tween(Motion.SWAP))) togetherWith
                (slideOutVertically(tween(Motion.SWAP * 3 / 4, easing = Motion.Out)) { -it / 2 } + fadeOut(tween(Motion.SWAP * 3 / 4)))
        },
        label = "swap",
    ) { Text(it, color = color, fontSize = size.sp) }
}

/** Toasts: in from the bottom edge, out the same way, one at a time, read out by TalkBack. */
@Stable
class Toasts {
    var text by mutableStateOf<String?>(null)
        private set
    private var job: Job? = null

    fun show(message: String, scope: kotlinx.coroutines.CoroutineScope, ms: Long = 2600) {
        job?.cancel()
        text = message
        job = scope.launch { delay(ms); text = null }
    }
}

@Composable
fun BoxScope.ToastHost(toasts: Toasts, bottom: Dp = 96.dp) {
    val still = reducedMotion()
    var last by remember { mutableStateOf("") }
    toasts.text?.let { last = it }
    AnimatedVisibility(
        toasts.text != null,
        Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = bottom, start = 24.dp, end = 24.dp),
        enter = if (still) fadeIn(tween(0)) else slideInVertically(tween(Motion.ENTER, easing = Motion.In)) { it } + fadeIn(tween(Motion.ENTER)),
        exit = if (still) fadeOut(tween(0)) else slideOutVertically(tween(Motion.EXIT, easing = Motion.Out)) { it } + fadeOut(tween(Motion.EXIT)),
    ) {
        Box(
            Modifier.clip(RoundedCornerShape(14.dp)).background(Hearth.CardStrong).padding(horizontal = 18.dp, vertical = 12.dp)
                .semantics { liveRegion = LiveRegionMode.Polite },
        ) { Text(last, color = Hearth.Text, fontSize = 15.sp) }
    }
}

/** Like: on the "on" press only, the heart pops and a small ring bursts; off is quiet. */
@Composable
fun LikeButton(liked: Boolean, count: Int, onToggle: () -> Unit, modifier: Modifier = Modifier) {
    val still = reducedMotion()
    val scale = remember { Animatable(1f) }
    val ring = remember { Animatable(0f) }
    val scope = rememberCoroutineScope()
    IconButton(
        {
            if (!liked && !still) scope.launch {
                launch { scale.snapTo(0.7f); scale.animateTo(1f, spring(dampingRatio = 0.4f, stiffness = Spring.StiffnessMedium)) }
                launch { ring.snapTo(0f); ring.animateTo(1f, tween(420, easing = Motion.In)); ring.snapTo(0f) }
            }
            onToggle()
        },
        modifier.size(56.dp),
    ) {
        Box(contentAlignment = Alignment.Center) {
            Canvas(Modifier.size(44.dp)) {
                val r = ring.value
                if (r > 0f) drawCircle(Hearth.Ember.copy(alpha = 1f - r), radius = size.minDimension / 2 * (0.5f + r / 2), style = Stroke(width = 3.dp.toPx() * (1f - r)))
            }
            Icon(
                if (liked) Icons.Filled.Favorite else Icons.Filled.FavoriteBorder,
                if (liked) "Liked, $count ${if (count == 1) "like" else "likes"}. Tap to take it back" else "Like",
                tint = if (liked) Hearth.Ember else Hearth.Text,
                modifier = Modifier.size(28.dp).graphicsLayer { scaleX = scale.value; scaleY = scale.value },
            )
        }
    }
}

/** A tick that draws itself when a wait ends well (Saved to your phone). */
@Composable
fun SuccessCheck(modifier: Modifier = Modifier, color: Color = Hearth.Ember) {
    val still = reducedMotion()
    val progress = remember { Animatable(if (still) 1f else 0f) }
    LaunchedEffect(Unit) { if (!still) progress.animateTo(1f, tween(420, easing = Motion.In)) }
    Canvas(modifier.size(22.dp)) {
        val path = Path().apply {
            moveTo(size.width * 0.18f, size.height * 0.54f)
            lineTo(size.width * 0.42f, size.height * 0.76f)
            lineTo(size.width * 0.84f, size.height * 0.28f)
        }
        val measure = PathMeasure().apply { setPath(path, false) }
        val part = Path()
        measure.getSegment(0f, measure.length * progress.value, part, true)
        drawPath(part, color, style = Stroke(width = 3.dp.toPx(), cap = StrokeCap.Round))
    }
}

/** Where a picture is still loading: its shape, with a slow sheen (still when animations are off). */
fun Modifier.skeleton(still: Boolean, shift: Float): Modifier = drawBehind {
    val base = Color(0xFF1A2133)
    if (still) {
        drawRect(base)
        return@drawBehind
    }
    val w = size.width
    drawRect(
        Brush.linearGradient(
            listOf(base, Color(0xFF242C42), base),
            start = Offset(-w + shift * 3 * w, 0f),
            end = Offset(shift * 3 * w, size.height),
        ),
    )
}

/** The sheen's position, shared by every tile on screen so they move together. */
@Composable
fun skeletonShift(): Float {
    val t = rememberInfiniteTransition(label = "sheen")
    val v by t.animateFloat(0f, 1f, infiniteRepeatable(tween(1300, easing = LinearEasing), RepeatMode.Restart), label = "sheen")
    return v
}
