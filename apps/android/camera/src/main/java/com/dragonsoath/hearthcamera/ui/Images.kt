package com.dragonsoath.hearthcamera.ui

import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import com.dragonsoath.hearthcamera.core.Viewer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

/** Where the screens get pictures: the vault through the person's key, or stand-ins in tests. */
interface Pictures {
    suspend fun picture(id: String, preview: Boolean = false): ImageBitmap?
    suspend fun avatar(userId: String): ImageBitmap?
    /** Already at hand (in memory): shown at once, without a loading frame. */
    fun cached(key: String): ImageBitmap? = null
}

/**
 * The vault's pictures, kept in memory while the app is open and on the phone's cache (which
 * Android may clear), so scrolling back over thousands is quick and nothing is fetched twice.
 */
class VaultPictures(private val viewer: Viewer, private val cacheDir: File?) : Pictures {
    override suspend fun picture(id: String, preview: Boolean): ImageBitmap? =
        load("${if (preview) "p" else "t"}-$id") { viewer.thumbnail(id, preview) }

    override fun cached(key: String): ImageBitmap? = memory.get(key)

    override suspend fun avatar(userId: String): ImageBitmap? {
        if (userId in noAvatar) return null
        return load("a-$userId") { viewer.avatar(userId) } ?: run { noAvatar += userId; null }
    }

    private suspend fun load(key: String, fetch: () -> ByteArray?): ImageBitmap? {
        memory.get(key)?.let { return it }
        val bytes = withContext(Dispatchers.IO) {
            val file = cacheDir?.let { File(it, "vault/$key") }
            file?.takeIf { it.exists() }?.readBytes()
                ?: runCatching { fetch() }.getOrNull()?.also { b ->
                    file?.let { f -> runCatching { f.parentFile?.mkdirs(); f.writeBytes(b) } }
                }
        } ?: return null
        val bmp = withContext(Dispatchers.Default) { BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap() } ?: return null
        memory.put(key, bmp)
        return bmp
    }

    companion object {
        /** About 64 MB of pictures in memory. */
        private val memory = object : LruCache<String, ImageBitmap>(64 * 1024 * 1024) {
            override fun sizeOf(key: String, value: ImageBitmap) = value.width * value.height * 4
        }
        private val noAvatar = mutableSetOf<String>()
    }
}

/** No folder to read pictures from yet: every picture is still loading. */
object NoPictures : Pictures {
    override suspend fun picture(id: String, preview: Boolean): ImageBitmap? = null
    override suspend fun avatar(userId: String): ImageBitmap? = null
}

@Composable
fun rememberPicture(pictures: Pictures, id: String, preview: Boolean = false): ImageBitmap? {
    var bmp by remember(id, preview) { mutableStateOf(pictures.cached("${if (preview) "p" else "t"}-$id")) }
    LaunchedEffect(id, preview) { if (bmp == null) bmp = pictures.picture(id, preview) }
    return bmp
}

@Composable
fun rememberAvatar(pictures: Pictures, userId: String): ImageBitmap? {
    var bmp by remember(userId) { mutableStateOf(pictures.cached("a-$userId")) }
    LaunchedEffect(userId) { if (bmp == null) bmp = pictures.avatar(userId) }
    return bmp
}
