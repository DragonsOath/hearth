package com.dragonsoath.hearthcamera.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.PhotoCamera
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.dragonsoath.hearthcamera.Folder
import com.dragonsoath.hearthcamera.core.AlbumInfo
import com.dragonsoath.hearthcamera.core.Gallery
import com.dragonsoath.hearthcamera.core.RemoteAsset

/** A folder on the home screen: what the vault has in it, and how much is new since last time. */
data class HomeFolder(
    val folder: Folder,
    val info: AlbumInfo? = null,
    val items: List<RemoteAsset>? = null,
    val fresh: Int = 0,
)

/**
 * Home (round two): every folder the person is in, with its cover, what's in it and "12 new";
 * the camera is one tap away, always.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(
    folders: List<HomeFolder>,
    /** Each folder's pictures, through the key for its vault. */
    pictures: (Folder) -> Pictures,
    refreshing: Boolean,
    saving: String,
    notifyNew: Boolean,
    status: String,
    onRefresh: () -> Unit,
    onOpen: (Folder) -> Unit,
    onCamera: () -> Unit,
    onNotifyNew: (Boolean) -> Unit,
) {
    var menu by remember { mutableStateOf(false) }
    val active = folders.filter { it.folder.isDefault || !it.folder.done }
    val finished = folders.filter { !it.folder.isDefault && it.folder.done }
    Box(Modifier.fillMaxSize().background(Hearth.Night)) {
        Column(Modifier.fillMaxSize().statusBarsPadding()) {
            Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp, top = 10.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Mark(36)
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text("Shared photos", color = Hearth.Cream, fontSize = 22.sp, fontWeight = FontWeight.SemiBold)
                    if (status.isNotBlank()) Text(status, color = Hearth.Muted, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                Box {
                    IconButton({ menu = true }, Modifier.size(48.dp)) { Icon(Icons.Filled.Settings, "Settings", tint = Hearth.Text) }
                    DropdownMenu(menu, { menu = false }, containerColor = Hearth.CardStrong) {
                        DropdownMenuItem(
                            text = {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Column(Modifier.weight(1f)) {
                                        Text("Tell me about new photos", color = Hearth.Text)
                                        Text("At most once an hour per folder", color = Hearth.Muted, fontSize = 12.sp)
                                    }
                                    Spacer(Modifier.width(12.dp))
                                    Switch(notifyNew, null, colors = SwitchDefaults.colors(checkedTrackColor = Hearth.Ember))
                                }
                            },
                            onClick = { onNotifyNew(!notifyNew) },
                        )
                    }
                }
            }
            PullToRefreshBox(refreshing, onRefresh, Modifier.fillMaxSize()) {
                LazyColumn(
                    Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 120.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    items(active, key = { it.folder.albumId }) { FolderCard(it, pictures(it.folder), onOpen) }
                    if (finished.isNotEmpty()) {
                        item { Text("Finished", color = Hearth.Muted, fontSize = 13.sp, modifier = Modifier.padding(top = 8.dp, start = 4.dp)) }
                        items(finished, key = { it.folder.albumId }) { FolderCard(it, pictures(it.folder), onOpen) }
                    }
                }
            }
        }
        // The camera, always one tap away.
        Row(
            Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 22.dp)
                .clip(RoundedCornerShape(32.dp)).background(Hearth.Flame).clickable(onClick = onCamera)
                .semantics { contentDescription = "Camera, saving to $saving" }
                .padding(horizontal = 26.dp, vertical = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(Icons.Filled.PhotoCamera, null, tint = Color(0xFF1A0D05), modifier = Modifier.size(26.dp))
            Spacer(Modifier.width(10.dp))
            Column {
                Text("Camera", color = Color(0xFF1A0D05), fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                Text("Saving to $saving", color = Color(0xCC1A0D05), fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

@Composable
private fun FolderCard(f: HomeFolder, pictures: Pictures, onOpen: (Folder) -> Unit) {
    val still = reducedMotion()
    val shift = skeletonShift()
    val cover = f.info?.coverId?.let { rememberPicture(pictures, it, preview = true) }
    val tint = Hearth.tint(f.folder.color)
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(Hearth.Card)
            .border(1.dp, if (f.folder.isDefault) Hearth.Line else tint.copy(alpha = 0.45f), RoundedCornerShape(20.dp))
            .clickable { onOpen(f.folder) },
    ) {
        Box(Modifier.fillMaxWidth().aspectRatio(16f / 9f).then(if (cover == null && f.info?.coverId != null) Modifier.skeleton(still, shift) else Modifier.background(Color(0xFF151B2B)))) {
            cover?.let { Image(it, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) }
            Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xCC0B0F1A)))))
            if (f.fresh > 0) Text(
                "${f.fresh} new",
                color = Color(0xFF1A0D05), fontSize = 13.sp, fontWeight = FontWeight.SemiBold,
                modifier = Modifier.align(Alignment.TopEnd).padding(12.dp).clip(RoundedCornerShape(12.dp)).background(Hearth.Brass).padding(horizontal = 10.dp, vertical = 4.dp),
            )
        }
        Row(Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(12.dp).clip(CircleShape).background(if (f.folder.isDefault) Hearth.Muted else tint))
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text(f.folder.name, color = Hearth.Cream, fontSize = 18.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(
                    f.items?.let { Gallery.countWords(it) + (f.info?.people?.size?.let { n -> " · $n people" } ?: "") } ?: "Loading...",
                    color = Hearth.Muted, fontSize = 14.sp,
                )
            }
        }
    }
    Spacer(Modifier.height(0.dp))
}
