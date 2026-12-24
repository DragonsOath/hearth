package com.dragonsoath.hearthcamera.ui

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.PhotoCamera
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** How much room a list leaves at its end so its last row can scroll clear of the camera button. */
val CameraButtonRoom = 104.dp

/**
 * The way back to the camera from every other screen: one round shutter, always in the same
 * place (bottom right, clear of the phone's own buttons), opening the camera on [saving].
 * [lift] raises it over a screen's own bottom bar; [label] (home) says where it saves.
 * It presses in like the camera's shutter; with the phone's animations off it only ripples.
 */
@Composable
fun BoxScope.CameraButton(saving: String, onClick: () -> Unit, lift: Dp = 0.dp, label: Boolean = false) {
    val press = remember { MutableInteractionSource() }
    val pressed by press.collectIsPressedAsState()
    val still = reducedMotion()
    val squeeze by animateFloatAsState(if (pressed && !still) 0.92f else 1f, tween(if (pressed) 90 else 160, easing = Motion.In), label = "camera")
    val shape = if (label) RoundedCornerShape(36.dp) else CircleShape
    Row(
        Modifier.align(Alignment.BottomEnd).navigationBarsPadding().padding(end = 20.dp, bottom = 20.dp + lift)
            .graphicsLayer { scaleX = squeeze; scaleY = squeeze }
            .shadow(10.dp, shape)
            .clip(shape)
            .background(if (label) Hearth.CardStrong else Color(0xD90B0F1A))
            .then(if (label) Modifier.border(1.dp, Hearth.Line, shape) else Modifier)
            .clickable(interactionSource = press, indication = ripple(color = Hearth.Brass), role = Role.Button, onClickLabel = "Open the camera", onClick = onClick)
            .semantics { contentDescription = "Camera, saving to $saving" },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (label) Column(Modifier.padding(start = 22.dp, end = 14.dp).widthIn(max = 200.dp).clearAndSetSemantics {}) {
            Text("Camera", color = Hearth.Cream, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
            Text("Saving to $saving", color = Hearth.Muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        // The shutter: a ring around an ember disc, like the one that takes the photo.
        Box(Modifier.size(64.dp).border(3.dp, Hearth.Cream, CircleShape), contentAlignment = Alignment.Center) {
            Box(Modifier.size(50.dp).clip(CircleShape).background(Hearth.Flame), contentAlignment = Alignment.Center) {
                Icon(Icons.Filled.PhotoCamera, null, tint = Color(0xFF1A0D05), modifier = Modifier.size(24.dp))
            }
        }
    }
}
