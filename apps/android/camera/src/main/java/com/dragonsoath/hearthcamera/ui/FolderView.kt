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
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.dragonsoath.hearthcamera.Folder
import com.dragonsoath.hearthcamera.core.AlbumInfo
import com.dragonsoath.hearthcamera.core.Gallery
import com.dragonsoath.hearthcamera.core.RemoteAsset
import com.dragonsoath.hearthcamera.core.Show
import java.time.LocalDate

/** What a folder's menu can do. */
data class FolderActions(
    val back: () -> Unit,
    val refresh: () -> Unit,
    val open: (List<RemoteAsset>, Int) -> Unit,
    val syncNow: () -> Unit,
    val openInImmich: () -> Unit,
    val leave: () -> Unit,
    /** Only for folders the person made from the camera. */
    val whoCanSee: (() -> Unit)? = null,
    /** Straight to the camera, saving to this folder. */
    val camera: () -> Unit = {},
)

/** A folder: everyone's photos and videos, newest first, by day, each with who shared it. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FolderView(
    folder: Folder,
    info: AlbumInfo?,
    items: List<RemoteAsset>?,
    me: String,
    pictures: Pictures,
    refreshing: Boolean,
    act: FolderActions,
    today: LocalDate = LocalDate.now(),
    /** Where the camera button saves: this folder, or the last-used one when this one is finished. */
    cameraSaving: String = folder.name,
) {
    var show by remember(folder.albumId) { mutableStateOf<Show>(Show.Everyone) }
    var menu by remember { mutableStateOf(false) }
    var leaving by remember { mutableStateOf(false) }
    val people = info?.people.orEmpty()
    val shown = items?.let { Gallery.filter(it, show, me) }
    val days = shown?.let { Gallery.days(it, today) }
    val still = reducedMotion()
    val shift = skeletonShift()
    Column(Modifier.fillMaxSize().background(Hearth.Night).statusBarsPadding()) {
        Row(Modifier.fillMaxWidth().padding(4.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(act.back, Modifier.size(48.dp)) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back", tint = Hearth.Text) }
            Column(Modifier.weight(1f)) {
                Text(folder.name, color = Hearth.Cream, fontSize = 20.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.semantics { heading() })
                items?.let { Text(Gallery.summary(it, people, me), color = Hearth.Muted, fontSize = 13.sp) }
            }
            Box {
                IconButton({ menu = true }, Modifier.size(48.dp)) { Icon(Icons.Filled.MoreVert, "More", tint = Hearth.Text) }
                DropdownMenu(menu, { menu = false }, containerColor = Hearth.CardStrong) {
                    DropdownMenuItem({ Text("Send now") }, { menu = false; act.syncNow() })
                    DropdownMenuItem({ Text("Open in Immich") }, { menu = false; act.openInImmich() })
                    act.whoCanSee?.let { w -> DropdownMenuItem({ Text("Who can see this") }, { menu = false; w() }) }
                    DropdownMenuItem({ Text("Leave ${folder.name}") }, { menu = false; leaving = true })
                }
            }
        }
        // Everyone / Only mine / each other person who has shared something here / Videos.
        val sharers = Gallery.sharers(items.orEmpty(), people)
        val chips = buildList {
            add("Everyone" to Show.Everyone)
            add("Only mine" to Show.Mine)
            sharers.filter { it != me }.forEach { id -> people[id]?.takeIf { it.isNotBlank() }?.let { add(it to Show.Person(id)) } }
            add("Videos" to Show.Videos)
        }
        LazyRow(contentPadding = PaddingValues(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            items(chips, key = { it.first + it.second.hashCode() }) { (label, s) ->
                FilterChip(
                    selected = show == s,
                    onClick = { show = s },
                    label = { Text(label, fontSize = 14.sp) },
                    colors = FilterChipDefaults.filterChipColors(selectedContainerColor = Hearth.Ember, selectedLabelColor = Color(0xFF1A0D05), labelColor = Hearth.Text),
                )
            }
        }
        PullToRefreshBox(refreshing, act.refresh, Modifier.fillMaxSize()) {
            when {
                days == null -> LazyVerticalGrid(GridCells.Adaptive(108.dp), Modifier.fillMaxSize(), userScrollEnabled = false) {
                    // The grid's shape while the folder loads.
                    items(List(18) { it }) { Box(Modifier.aspectRatio(1f).padding(1.dp).skeleton(still, shift)) }
                }
                days.isEmpty() -> Box(Modifier.fillMaxSize().padding(32.dp), contentAlignment = Alignment.Center) {
                    Text(
                        if (show == Show.Everyone) "Nothing here yet. Photos and videos anyone in ${folder.name} takes or puts in its folder show up here." else "Nothing to show with that choice.",
                        color = Hearth.Muted, fontSize = 15.sp,
                    )
                }
                else -> {
                    val flat = days.flatMap { it.items }
                    LazyVerticalGrid(
                        GridCells.Adaptive(108.dp), Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(bottom = CameraButtonRoom),
                        horizontalArrangement = Arrangement.spacedBy(2.dp),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        for (day in days) {
                            item(key = "d-${day.date}", span = { GridItemSpan(maxLineSpan) }) {
                                Text(day.label, color = Hearth.Cream, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = 14.dp, top = 16.dp, bottom = 8.dp).semantics { heading() })
                            }
                            items(day.items, key = { it.id }) { a ->
                                Tile(a, people, me, pictures, still, shift) { act.open(flat, flat.indexOf(a)) }
                            }
                        }
                    }
                }
            }
            // Back to the camera, saving to this folder: the same button as on every other screen.
            CameraButton(cameraSaving, act.camera)
        }
    }
    if (leaving) AlertDialog(
        onDismissRequest = { leaving = false },
        containerColor = Hearth.CardStrong,
        title = { Text("Leave ${folder.name}?", color = Hearth.Cream) },
        text = { Text("Everything you shared in ${folder.name} is removed from the vault. The copies on your phone stay.", color = Hearth.Muted) },
        confirmButton = { TextButton({ leaving = false; act.leave() }) { Text("Leave", color = Hearth.Ember) } },
        dismissButton = { TextButton({ leaving = false }) { Text("Stay", color = Hearth.Muted) } },
    )
}

@Composable
private fun Tile(a: RemoteAsset, people: Map<String, String>, me: String, pictures: Pictures, still: Boolean, shift: Float, onClick: () -> Unit) {
    val bmp = rememberPicture(pictures, a.id)
    val who = if (a.ownerId == me) "you" else people[a.ownerId] ?: "someone"
    Box(
        Modifier.aspectRatio(1f).then(if (bmp == null) Modifier.skeleton(still, shift) else Modifier).clickable(onClick = onClick)
            .semantics { contentDescription = "${if (a.video) "Video" else "Photo"} shared by $who" },
    ) {
        bmp?.let { Image(it, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) }
        if (a.video) Row(
            Modifier.align(Alignment.TopStart).padding(5.dp).clip(RoundedCornerShape(8.dp)).background(Color(0x99000000)).padding(horizontal = 5.dp, vertical = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(Icons.Filled.PlayArrow, null, tint = Color.White, modifier = Modifier.size(14.dp))
            a.duration?.let { Text(videoLength(it), color = Color.White, fontSize = 11.sp) }
        }
        Avatar(a.ownerId, people[a.ownerId] ?: if (a.ownerId == me) "You" else "?", pictures, 24, Modifier.align(Alignment.BottomEnd).padding(5.dp))
    }
}

/** Someone's picture, or their initials on their colour. */
@Composable
fun Avatar(userId: String, name: String, pictures: Pictures, size: Int, modifier: Modifier = Modifier) {
    val bmp = rememberAvatar(pictures, userId)
    Box(modifier.size(size.dp).clip(CircleShape).border(1.5.dp, Hearth.Night, CircleShape).background(avatarColor(userId)), contentAlignment = Alignment.Center) {
        if (bmp != null) Image(bmp, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        else Text(Gallery.initials(name), color = Color(0xFF1A0D05), fontSize = (size * 0.4f).sp, fontWeight = FontWeight.SemiBold)
    }
}

private val AVATAR_COLORS = listOf(Color(0xFFF08A3C), Color(0xFFFFC56B), Color(0xFF4FA3FF), Color(0xFF3DDC97), Color(0xFFF06292), Color(0xFFB39DDB))
fun avatarColor(userId: String): Color = AVATAR_COLORS[(userId.hashCode() and 0x7fffffff) % AVATAR_COLORS.size]

/** "0:01:05.120000" to "1:05". */
fun videoLength(d: String): String {
    val p = d.substringBefore('.').split(':').mapNotNull { it.toIntOrNull() }
    if (p.size != 3) return ""
    val (h, m, s) = p
    return if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%d:%02d".format(m, s)
}
