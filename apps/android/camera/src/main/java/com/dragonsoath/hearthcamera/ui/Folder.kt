package com.dragonsoath.hearthcamera.ui

import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.dragonsoath.hearthcamera.Folder
import com.dragonsoath.hearthcamera.core.AppPeople
import com.dragonsoath.hearthcamera.core.Immich
import com.dragonsoath.hearthcamera.core.RemoteAsset
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Thumbnails from the vault, kept in memory while the app is open. */
object Thumbs {
    private val cache = LruCache<String, ImageBitmap>(240)

    suspend fun load(immich: Immich, id: String): ImageBitmap? {
        cache.get(id)?.let { return it }
        val bytes = withContext(Dispatchers.IO) { runCatching { immich.thumbnail(id) }.getOrNull() } ?: return null
        val bmp = withContext(Dispatchers.Default) { BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap() } ?: return null
        cache.put(id, bmp)
        return bmp
    }
}

@Composable
private fun thumb(immich: Immich, id: String): ImageBitmap? {
    var bmp by remember(id) { mutableStateOf<ImageBitmap?>(null) }
    LaunchedEffect(id) { bmp = Thumbs.load(immich, id) }
    return bmp
}

/** The group's photos and videos, newest first, from everyone in the folder. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FolderScreen(folder: Folder, immich: Immich, me: String, onBack: () -> Unit, onSyncNow: () -> Unit, onLeave: () -> Unit) {
    var menu by remember { mutableStateOf(false) }
    var leaving by remember { mutableStateOf(false) }
    var open by remember { mutableStateOf<RemoteAsset?>(null) }
    var assets by remember(folder.albumId) { mutableStateOf<List<RemoteAsset>?>(null) }
    LaunchedEffect(folder.albumId) {
        assets = withContext(Dispatchers.IO) { runCatching { immich.folder(folder.albumId) }.getOrNull() }
            ?.sortedByDescending { it.takenAt }
            ?: emptyList()
    }
    Column(Modifier.fillMaxSize().background(Hearth.Night).statusBarsPadding()) {
        Row(Modifier.fillMaxWidth().padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back", tint = Hearth.Text) }
            Column(Modifier.weight(1f)) {
                Text(folder.name, color = Hearth.Cream, fontSize = 20.sp, fontWeight = FontWeight.SemiBold)
                val a = assets
                if (a != null) {
                    val mine = a.count { it.ownerId == me }
                    Text("${a.size} shared, $mine by you", color = Hearth.Muted, fontSize = 13.sp)
                }
            }
            Box {
                IconButton({ menu = true }) { Icon(Icons.Filled.MoreVert, "More", tint = Hearth.Text) }
                DropdownMenu(menu, { menu = false }) {
                    DropdownMenuItem({ Text("Send now") }, { menu = false; onSyncNow() })
                    DropdownMenuItem({ Text("Leave ${folder.name}") }, { menu = false; leaving = true })
                }
            }
        }
        val a = assets
        when {
            a == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Text("Loading...", color = Hearth.Muted) }
            a.isEmpty() -> Box(Modifier.fillMaxSize().padding(32.dp), contentAlignment = Alignment.Center) {
                Text("Nothing here yet. Photos and videos put in the ${folder.name} folder on any phone in the group show up here.", color = Hearth.Muted, fontSize = 15.sp)
            }
            else -> LazyVerticalGrid(GridCells.Adaptive(110.dp), Modifier.fillMaxSize(), horizontalArrangement = Arrangement.spacedBy(2.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                items(a, key = { it.id }) { asset ->
                    Box(Modifier.aspectRatio(1f).background(Hearth.Card).clickable { open = asset }) {
                        val bmp = thumb(immich, asset.id)
                        bmp?.let { Image(it, asset.name, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) }
                        if (asset.video) Icon(Icons.Filled.PlayArrow, "Video", tint = Color.White, modifier = Modifier.align(Alignment.BottomStart).padding(4.dp).size(20.dp))
                    }
                }
            }
        }
    }

    open?.let { asset ->
        ModalBottomSheet({ open = null }, containerColor = Hearth.Night) {
            Column(Modifier.fillMaxWidth().padding(bottom = 24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                val bmp = thumb(immich, asset.id)
                bmp?.let { Image(it, asset.name, Modifier.fillMaxWidth(), contentScale = ContentScale.FillWidth) }
                Spacer(Modifier.size(10.dp))
                Text(if (asset.ownerId == me) "Shared by you" else "Shared by someone in ${folder.name}", color = Hearth.Muted, fontSize = 13.sp)
                if (asset.video) Text("Videos play in Immich or in Hearth.", color = Hearth.Muted, fontSize = 13.sp)
            }
        }
    }

    if (leaving) AlertDialog(
        onDismissRequest = { leaving = false },
        containerColor = Hearth.CardStrong,
        title = { Text("Leave ${folder.name}?", color = Hearth.Cream) },
        text = { Text("Everything you shared in ${folder.name} is removed from the vault. The copies on your phone stay.", color = Hearth.Muted) },
        confirmButton = { TextButton({ leaving = false; onLeave() }) { Text("Leave", color = Hearth.Ember) } },
        dismissButton = { TextButton({ leaving = false }) { Text("Stay", color = Hearth.Muted) } },
    )
}

/** "Move to <folder>": photos shared into Hearth Camera from the phone's gallery. */
@Composable
fun MoveScreen(count: Int, active: List<Folder>, finished: List<Folder>, onPick: (Folder) -> Unit, onCancel: () -> Unit) {
    Page {
        Mark(56)
        Eyebrow("Move ${if (count == 1) "1 item" else "$count items"}")
        Title("Move to...")
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            for (f in active) FolderRow(f, onPick)
            if (finished.isNotEmpty()) {
                Text("Finished", color = Hearth.Muted, fontSize = 12.sp, modifier = Modifier.padding(top = 8.dp, start = 4.dp))
                for (f in finished) FolderRow(f, onPick)
            }
        }
        TextButton(onCancel) { Text("Cancel", color = Hearth.Muted) }
    }
}

@Composable
private fun FolderRow(f: Folder, onPick: (Folder) -> Unit) {
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(Color(0x14FFFFFF)).clickable { onPick(f) }.padding(14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(10.dp).clip(CircleShape).background(if (f.isDefault) Hearth.Muted else Hearth.tint(f.color)))
        Spacer(Modifier.width(12.dp))
        Text(f.name, color = Hearth.Text, fontSize = 16.sp)
    }
}

/** While a share is copied in. */
@Composable
fun Busy(text: String) {
    Page {
        Mark(56)
        Lead(text)
    }
}

/** "Who can see this": tick who is in a folder the person made. They always stay in it. */
@Composable
fun PeopleScreen(folder: Folder, load: suspend () -> AppPeople, save: suspend (List<String>) -> AppPeople, onDone: () -> Unit) {
    var people by remember { mutableStateOf<AppPeople?>(null) }
    var chosen by remember { mutableStateOf(setOf<String>()) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(folder.albumId) {
        runCatching { load() }
            .onSuccess { people = it; chosen = it.members.map { m -> m.userId }.toSet() }
            .onFailure { error = it.message ?: "Couldn't load who is in it just now." }
    }
    Page {
        Eyebrow(folder.name)
        Title("Who can see this")
        val p = people
        when {
            p == null && error == null -> CircularProgressIndicator(color = Hearth.Ember)
            p == null -> Lead(error!!)
            else -> {
                Lead(if (p.members.isEmpty() && p.others.isEmpty() && p.fixed.isEmpty()) "Only you, for now. People join when the owner invites them." else "You and the people ticked here see everything in ${folder.name}.")
                Column(Modifier.fillMaxWidth()) {
                    for (person in (p.members + p.others).sortedBy { it.name }) Row(
                        Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable(enabled = !busy) {
                            chosen = if (person.userId in chosen) chosen - person.userId else chosen + person.userId
                        }.padding(vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Checkbox(person.userId in chosen, null, colors = CheckboxDefaults.colors(checkedColor = Hearth.Ember))
                        Spacer(Modifier.width(8.dp))
                        Text(person.name, color = Hearth.Text, fontSize = 16.sp)
                    }
                    for (person in p.fixed) Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(true, null, enabled = false)
                        Spacer(Modifier.width(8.dp))
                        Text(person.name, color = Hearth.Muted, fontSize = 16.sp)
                    }
                    if (p.fixed.isNotEmpty()) Text(
                        "The owner added ${if (p.fixed.size == 1) "this person" else "these people"} in Immich, so only the owner can take them out.",
                        color = Hearth.Muted, fontSize = 13.sp,
                    )
                }
                error?.let { Text(it, color = Hearth.Brass, fontSize = 14.sp) }
                Primary(if (busy) "Saving..." else "Save", enabled = !busy) {
                    busy = true
                    error = null
                    scope.launch {
                        runCatching { save(chosen.toList()) }
                            .onSuccess { onDone() }
                            .onFailure { error = it.message ?: "That didn't save just now." }
                        busy = false
                    }
                }
            }
        }
        TextButton(onDone, enabled = !busy) { Text("Back", color = Hearth.Muted) }
    }
}
