package com.dragonsoath.hearthcamera.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.dragonsoath.hearthcamera.core.Invite
import com.dragonsoath.hearthcamera.core.Invites
import com.dragonsoath.hearthcamera.core.JoinInfo
import kotlinx.coroutines.launch

/** Hearth's mark: a rounded frame with a flame, in the ember gradient. */
@Composable
fun Mark(size: Int = 72) {
    Canvas(Modifier.size(size.dp)) {
        val s = this.size.width / 64f
        val flame = Brush.linearGradient(listOf(androidx.compose.ui.graphics.Color(0xFFD9622B), Hearth.Ember, Hearth.Brass), start = Offset(10 * s, 56 * s), end = Offset(54 * s, 8 * s))
        drawRoundRect(flame, topLeft = Offset(7 * s, 11 * s), size = Size(50 * s, 42 * s), cornerRadius = CornerRadius(11 * s), style = Stroke(4.5f * s))
        val p = Path().apply {
            moveTo(32 * s, 22 * s)
            cubicTo(37 * s, 27.5f * s, 41 * s, 31.6f * s, 41 * s, 37 * s)
            cubicTo(41 * s, 42 * s, 37 * s, 46 * s, 32 * s, 46 * s)
            cubicTo(27 * s, 46 * s, 23 * s, 42 * s, 23 * s, 37 * s)
            cubicTo(23 * s, 33.6f * s, 24.6f * s, 30.8f * s, 27 * s, 28.6f * s)
            cubicTo(27.3f * s, 31.2f * s, 28.6f * s, 32.9f * s, 30.4f * s, 33.5f * s)
            cubicTo(29.2f * s, 29.6f * s, 29.7f * s, 25.6f * s, 32 * s, 22 * s)
            close()
        }
        drawPath(p, flame)
    }
}

@Composable
fun Page(content: @Composable () -> Unit) {
    Box(
        Modifier.fillMaxSize().background(
            Brush.radialGradient(listOf(androidx.compose.ui.graphics.Color(0xFF2A1A14), Hearth.Night), radius = 1400f),
        ).systemBarsPadding().padding(24.dp),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            Modifier.fillMaxWidth().background(Hearth.Card, RoundedCornerShape(28.dp)).border(1.dp, Hearth.Line, RoundedCornerShape(28.dp)).padding(28.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) { content() }
    }
}

@Composable
fun Eyebrow(text: String) = Text(text.uppercase(), color = Hearth.Brass, fontSize = 12.sp, letterSpacing = 2.sp, fontWeight = FontWeight.SemiBold)

@Composable
fun Title(text: String) = Text(text, color = Hearth.Cream, fontSize = 26.sp, lineHeight = 32.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center)

@Composable
fun Lead(text: String) = Text(text, color = Hearth.Muted, fontSize = 16.sp, lineHeight = 23.sp, textAlign = TextAlign.Center)

@Composable
fun Primary(text: String, enabled: Boolean = true, onClick: () -> Unit) = Button(
    onClick, enabled = enabled, modifier = Modifier.fillMaxWidth().height(54.dp), shape = RoundedCornerShape(16.dp),
    colors = ButtonDefaults.buttonColors(containerColor = Hearth.Ember, contentColor = androidx.compose.ui.graphics.Color(0xFF1A0D05)),
) { Text(text, fontSize = 17.sp, fontWeight = FontWeight.SemiBold) }

/**
 * No folder yet. The invite page copies the invite when Download is tapped, so it is picked up
 * from the clipboard once, as soon as the app can read it (Android says it was read). Otherwise
 * scan its QR code, and pasting is kept as the last way (12-21: a person who scanned the invite's
 * QR code had no link to paste after installing).
 */
@Composable
fun Welcome(allowPlain: Boolean, onInvite: (Invite) -> Unit, clipboard: () -> String? = { null }) {
    var text by remember { mutableStateOf("") }
    var scanning by remember { mutableStateOf(false) }
    var looked by rememberSaveable { mutableStateOf(false) }
    // Android lets an app read the clipboard only while its window has focus.
    val focused = LocalWindowInfo.current.isWindowFocused
    LaunchedEffect(focused) {
        if (focused && !looked) {
            looked = true
            clipboard()?.let { Invites.parse(it, allowPlain) }?.let(onInvite)
        }
    }
    if (scanning) {
        ScanInvite(allowPlain, onInvite = { scanning = false; onInvite(it) }, onCancel = { scanning = false })
        return
    }
    val invite = Invites.parse(text, allowPlain)
    Page {
        Mark()
        Eyebrow("Hearth Camera")
        Title("Open your invite")
        Lead("Scan the invite's QR code, or tap the invite link you were sent and then Open Hearth Camera.")
        Primary("Scan the invite's QR code") { scanning = true }
        Text("Or paste the link here", color = Hearth.Muted, fontSize = 14.sp)
        OutlinedTextField(
            text, { text = it }, Modifier.fillMaxWidth(), singleLine = true,
            placeholder = { Text("Paste your invite link") },
            shape = RoundedCornerShape(14.dp),
            colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = Hearth.Ember, unfocusedBorderColor = Hearth.Line),
        )
        if (text.isNotBlank() && invite == null) Text("That isn't an invite link.", color = Hearth.Brass, fontSize = 14.sp)
        if (invite != null) Primary("Continue") { onInvite(invite) }
    }
}

/** Who is inviting, then one tap to join. Opening the link never uses the invite up. */
@Composable
fun JoinScreen(
    invite: Invite,
    load: suspend () -> JoinInfo,
    join: suspend () -> Unit,
    onCancel: () -> Unit,
) {
    var info by remember { mutableStateOf<JoinInfo?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(invite) {
        runCatching { load() }.onSuccess { info = it }.onFailure { error = it.message ?: "The invite couldn't be read." }
    }
    Page {
        Mark()
        val i = info
        when {
            error != null && i == null -> {
                Eyebrow("Invite")
                Title("This invite didn't open")
                Lead(error!!)
                TextButton(onCancel) { Text("Back", color = Hearth.Brass) }
            }
            i == null -> CircularProgressIndicator(color = Hearth.Ember)
            i.status != "ready" -> {
                Eyebrow("Invite")
                Title(if (i.status == "used") "This invite was already used" else "This invite has ended")
                Lead("Ask ${i.owner} for a new link.")
                TextButton(onCancel) { Text("Back", color = Hearth.Brass) }
            }
            else -> {
                Eyebrow("Shared photos")
                Title("${i.owner} invited you to ${i.folder}")
                Lead("Hi ${i.person}. Photos and videos you put in the ${i.folder} folder on this phone are shared with everyone in it. Take them out and they're removed again.")
                Text("From ${invite.host}", color = Hearth.Muted, fontSize = 13.sp)
                Spacer(Modifier.height(4.dp))
                if (error != null) Text(error!!, color = Hearth.Brass, fontSize = 14.sp, textAlign = TextAlign.Center)
                Primary(if (busy) "Joining..." else "Join ${i.folder}", enabled = !busy) {
                    busy = true
                    error = null
                    scope.launch {
                        runCatching { join() }.onFailure { error = it.message ?: "Joining didn't work just now." }
                        busy = false
                    }
                }
                TextButton(onCancel) { Text("Not now", color = Hearth.Muted) }
            }
        }
    }
}

/** The one photo permission, explained before Android asks. */
@Composable
fun PhotoPermission(folder: String, onlySome: Boolean, ask: () -> Unit) {
    Page {
        Mark()
        Eyebrow("One permission")
        Title("Allow Hearth Camera to see your photos")
        Lead(
            if (onlySome) "Choose Allow all. With only some photos allowed, Hearth Camera can't see what you put in the $folder folder."
            else "When your phone asks, choose Allow all. Hearth Camera only ever reads the Hearth Shared folder: nothing else on your phone is sent.",
        )
        Primary(if (onlySome) "Open settings" else "Allow", onClick = ask)
    }
}

/** Joined: where to put things. */
@Composable
fun Joined(folder: String, onDone: () -> Unit) {
    Page {
        Mark()
        Eyebrow("You're in")
        Title(folder)
        Lead("Put photos or videos you want to share in Pictures, Hearth Shared, $folder. Or take them with Hearth Camera: they go there by themselves.")
        Primary("Open the camera", onClick = onDone)
    }
}
