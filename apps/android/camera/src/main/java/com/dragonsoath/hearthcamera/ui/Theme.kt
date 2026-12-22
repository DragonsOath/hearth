package com.dragonsoath.hearthcamera.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color

/** The invite page's colours (apps/server/src/vault/join-server.ts): ember on a night sky. */
object Hearth {
    val Night = Color(0xFF0B0F1A)
    val Card = Color(0xD6141A2A)
    val CardStrong = Color(0xF21C2338)
    val Ember = Color(0xFFF08A3C)
    val EmberDeep = Color(0xFFC9541F)
    val Brass = Color(0xFFFFC56B)
    val Cream = Color(0xFFF6EAD9)
    val Text = Color(0xFFF3F1EC)
    val Muted = Color(0xFFB9BFCC)
    val Line = Color(0x38F08A3C)
    val Flame = Brush.linearGradient(listOf(Color(0xFFD9622B), Ember, Brass))

    /** A folder's colour, as the Shared Vault panel shows it; the everyday folder is plain. */
    fun tint(color: String): Color = when (color) {
        "ember" -> Color(0xFFFF7A1A)
        "gold" -> Brass
        "rose" -> Color(0xFFF06292)
        "sky" -> Color(0xFF4FA3FF)
        "leaf" -> Color(0xFF3DDC97)
        "violet" -> Color(0xFFB39DDB)
        else -> Ember
    }
}

private val scheme = darkColorScheme(
    primary = Hearth.Ember,
    onPrimary = Color(0xFF1A0D05),
    secondary = Hearth.Brass,
    background = Hearth.Night,
    onBackground = Hearth.Text,
    surface = Hearth.CardStrong,
    onSurface = Hearth.Text,
    onSurfaceVariant = Hearth.Muted,
    outline = Hearth.Line,
)

@Composable
fun HearthTheme(content: @Composable () -> Unit) = MaterialTheme(colorScheme = scheme, content = content)
