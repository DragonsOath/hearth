package com.dragonsoath.hearthcamera.ui

import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import com.dragonsoath.hearthcamera.Folder
import com.dragonsoath.hearthcamera.core.AppPeople
import com.dragonsoath.hearthcamera.core.AppPerson
import com.dragonsoath.hearthcamera.core.Invite
import com.dragonsoath.hearthcamera.core.JoinInfo
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxSize
import org.junit.Rule
import org.junit.Test
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import com.dragonsoath.hearthcamera.core.AlbumInfo
import com.dragonsoath.hearthcamera.core.Activity
import com.dragonsoath.hearthcamera.core.PlayFault
import com.dragonsoath.hearthcamera.core.Playback
import com.dragonsoath.hearthcamera.core.RemoteAsset
import com.dragonsoath.hearthcamera.core.VideoSource
import java.time.Instant
import java.time.LocalDate

/** What a person sees, drawn on the computer. Images land in camera/src/test/snapshots. */
class ScreensTest {
    @get:Rule val paparazzi = Paparazzi(deviceConfig = DeviceConfig.PIXEL_6, theme = "android:Theme.Material.NoActionBar")

    private val invite = Invite("https://join.example.com", "T".repeat(43))
    private fun folder(name: String, default: Boolean) = Folder("id-$name", name, "https://photos.example.com", "u", "Mindy", default)

    @Test fun welcome() = paparazzi.snapshot { HearthTheme { Welcome(false, onInvite = {}) } }

    @Test fun invited() = paparazzi.snapshot {
        HearthTheme { JoinScreen(invite, load = { JoinInfo("ready", "Alex", "Mindy", "Lake trip") }, join = {}, onCancel = {}) }
    }

    @Test fun joined() = paparazzi.snapshot { HearthTheme { Joined("Lake trip") {} } }

    @Test fun permission() = paparazzi.snapshot { HearthTheme { PhotoPermission("Lake trip", onlySome = false) {} } }

    @Test fun moveTo() = paparazzi.snapshot {
        HearthTheme { MoveScreen(3, listOf(folder("Family", true), folder("Lake trip", false)), listOf(folder("Mum's 60th", false)), {}, {}) }
    }

    private fun camera(current: Folder, notes: List<String> = emptyList(), ui: CameraUi = CameraUi(), status: String = "All sent") = paparazzi.snapshot {
        val family = folder("Family", true)
        HearthTheme {
            CameraLayout(
                CameraState(current, family, listOf(family, folder("Lake trip", false)), false, status, notes, emptyMap(), null),
                CameraActions({}, {}, {}, {}, {}, {}, {}),
                ui, CameraControls(),
                preview = {
                    androidx.compose.foundation.layout.Box(
                        androidx.compose.ui.Modifier.fillMaxSize().background(
                            androidx.compose.ui.graphics.Brush.verticalGradient(listOf(androidx.compose.ui.graphics.Color(0xFF3A5F7A), androidx.compose.ui.graphics.Color(0xFF6E8B5A), androidx.compose.ui.graphics.Color(0xFF2E3A22))),
                        ),
                    )
                },
            )
        }
    }

    @Test fun cameraInAnEvent() = camera(folder("Lake trip", false))

    /** A folder made with the +: its own colour on the chip, and the view left clear. */
    @Test fun cameraInAFolderTheyMade() = camera(folder("Beach day", false).copy(color = "sky", mine = true))

    private val panelOpen = CameraUi(prefs = com.dragonsoath.hearthcamera.core.CameraPrefs(panel = true))

    /** The chip tapped: where it saves, the way back to the everyday folder, who can see it, and what's sent. */
    @Test fun cameraPanelOpen() = camera(folder("Beach day", false).copy(color = "sky", mine = true), ui = panelOpen)

    /** Closed, with photos still to send: the chip carries a dot, so nothing is hidden. */
    @Test fun cameraPanelClosedWaitingToSend() = camera(folder("Family", true), status = "3 waiting to send")

    /** Closed, with a problem only the person can sort out: a stronger dot. */
    @Test fun cameraPanelClosedWithAProblem() = camera(folder("Family", true), status = "The vault doesn't recognise this phone any more. Ask for a new invite.")

    @Test fun cameraPanelOpenWithAProblem() = camera(folder("Family", true), ui = panelOpen, status = "The vault doesn't recognise this phone any more. Ask for a new invite.")

    @Test fun newFolder() = paparazzi.snapshot {
        HearthTheme {
            androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.fillMaxSize().background(Hearth.Night)) {
                NewFolderDialog("Lake trip", { null }) {}
            }
        }
    }

    @Test fun whoCanSeeThis() = paparazzi.snapshot {
        HearthTheme {
            PeopleScreen(
                folder("Beach day", false),
                load = { AppPeople(listOf(AppPerson("u-sam", "Sam")), listOf(AppPerson("u-jordan", "Jordan")), listOf(AppPerson("u-kim", "Kim"))) },
                save = { AppPeople(emptyList(), emptyList()) },
                onDone = {},
            )
        }
    }

    @Test fun cameraAfterAnOwnerDelete() = camera(
        folder("Family", true),
        listOf("The vault owner removed 12 photos to free up space. Your copies on this phone are safe."),
    )

    // Round two: the viewer. Stand-in pictures (soft gradients) instead of the vault's.
    private val shades = listOf(0xFFE07A3C to 0xFF3B1F4F, 0xFF4FA3FF to 0xFF14304F, 0xFF3DDC97 to 0xFF0F3B2E, 0xFFFFC56B to 0xFF5A2A10, 0xFFF06292 to 0xFF3A1430)
    private fun gradient(seed: Int, w: Int = 240, h: Int = 240): ImageBitmap {
        val (a, b) = shades[(seed and 0x7fffffff) % shades.size]
        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        Canvas(bmp).drawPaint(Paint().apply { shader = LinearGradient(0f, 0f, w.toFloat(), h.toFloat(), a.toInt(), b.toInt(), Shader.TileMode.CLAMP) })
        return bmp.asImageBitmap()
    }
    private val stand = object : Pictures {
        override suspend fun picture(id: String, preview: Boolean) = cached(id)
        override suspend fun avatar(userId: String) = null
        override fun cached(key: String): ImageBitmap? = if (key.startsWith("a-")) null else gradient(key.removePrefix("t-").removePrefix("p-").hashCode(), if (key.startsWith("p-")) 720 else 240, if (key.startsWith("p-")) 960 else 240)
    }
    private val people = linkedMapOf("u-alex" to "Alex", "u" to "Mindy", "u-sam" to "Sam Lee")
    private val today = LocalDate.of(2026, 12, 21)
    private val items = (0 until 14).map { i ->
        val day = when { i < 4 -> 21; i < 9 -> 20; else -> 18 }
        RemoteAsset("p$i", listOf("u-sam", "u", "u-alex")[i % 3], "s$i", i % 5 == 2, Instant.parse("2026-12-${day}T1${i % 10}:00:00Z"), "p$i.jpg", Instant.parse("2026-12-21T09:00:00Z"), if (i % 5 == 2) "0:00:12.000000" else null)
    }
    private val info = AlbumInfo("id-Lake trip", "Lake trip", items.size, "p1", people, true)

    @Test fun home() = paparazzi.snapshot {
        HearthTheme {
            HomeScreen(
                listOf(
                    HomeFolder(folder("Family", true), info.copy(coverId = "p3"), items, 0),
                    HomeFolder(folder("Lake trip", false).copy(color = "sky"), info, items.take(5), 12),
                ),
                { stand }, false, "Lake trip", false, "Up to date", {}, {}, {}, {},
            )
        }
    }

    @Test fun folderByDay() = paparazzi.snapshot {
        HearthTheme { FolderView(folder("Lake trip", false), info, items, "u", stand, false, FolderActions({}, {}, { _, _ -> }, {}, {}, {}), today) }
    }

    @Test fun folderLoading() = paparazzi.snapshot {
        HearthTheme { FolderView(folder("Lake trip", false), null, null, "u", NoPictures, false, FolderActions({}, {}, { _, _ -> }, {}, {}, {}), today) }
    }

    @Test fun viewer() = paparazzi.snapshot {
        val likes = listOf(Activity("l1", "u-sam", "Sam Lee", true, null, null), Activity("c1", "u-alex", "Alex", false, "What a view!", null))
        HearthTheme {
            PhotoViewer(
                items, 1, people, "u", true, stand,
                ViewerActions({ likes }, { likes[0] }, {}, { _, _ -> likes[1] }, {}, {}, {}, { VideoSource("", emptyMap()) }),
                onBack = {}, today = today, cameraSaving = "Lake trip",
            )
        }
    }

    /** A video in the viewer, over a stand-in picture: the page of the pager, with the viewer's bars around it. */
    private fun video(ui: VideoUi) = paparazzi.snapshot {
        val clip = items[2]
        HearthTheme {
            androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.fillMaxSize().background(androidx.compose.ui.graphics.Color.Black)) {
                VideoStage(ui, stand.cached("p-${clip.id}"), {}, { _, _ -> }, {}, {}) {}
                CameraButton("Lake trip", {}, lift = ViewerBar)
            }
        }
    }

    /** Play was tapped: the still stays, with a spinner, until the video has a picture to show. */
    @Test fun videoLoading() = video(VideoUi(loading = true))

    @Test fun videoPlaying() = video(VideoUi(loading = false, playing = true, showing = false, position = 4_000, duration = 12_000, ratio = 9f / 16f))

    /** Immich hasn't finished its copy for playing, and this phone can't play the original. */
    @Test fun videoStillPreparing() = video(VideoUi(loading = false, problem = Playback.problem(PlayFault.Format)))

    /** A video recorded while the microphone wasn't allowed: it plays, and says it has no sound. */
    @Test fun videoRecordedWithoutSound() = video(VideoUi(loading = false, playing = false, showing = false, position = 2_000, duration = 5_000, ratio = 9f / 16f, silent = true))

    @Test fun videoCannotReachTheVault() = video(VideoUi(loading = false, problem = Playback.problem(PlayFault.Network)))

    /** A phone with three lenses and the maker's Night and Portrait: lens buttons, modes, looks. */
    @Test fun cameraFull() = camera(
        folder("Family", true),
        ui = CameraUi(
            prefs = com.dragonsoath.hearthcamera.core.CameraPrefs(flash = com.dragonsoath.hearthcamera.core.Flash.ON, grid = true, timer = com.dragonsoath.hearthcamera.core.Timer.THREE),
            support = com.dragonsoath.hearthcamera.CameraSupport(
                modes = listOf(com.dragonsoath.hearthcamera.core.Shoot.PHOTO, com.dragonsoath.hearthcamera.core.Shoot.VIDEO, com.dragonsoath.hearthcamera.core.Shoot.NIGHT, com.dragonsoath.hearthcamera.core.Shoot.PORTRAIT),
                zoomMin = 0.5f, zoomMax = 10f, exposure = -12..12,
            ),
            zoom = 2f,
            focus = androidx.compose.ui.geometry.Offset(420f, 900f),
            locked = true,
            savedCount = 1,
            last = gradient(3, 120, 120),
        ),
    )

    /** Video chosen without the microphone: one line says so, and a tap on it asks. */
    @Test fun cameraVideoWithoutTheMicrophone() = camera(
        folder("Lake trip", false),
        ui = CameraUi(prefs = com.dragonsoath.hearthcamera.core.CameraPrefs(shoot = com.dragonsoath.hearthcamera.core.Shoot.VIDEO), sound = com.dragonsoath.hearthcamera.core.Sound.NOT_ALLOWED),
    )

    /** Recording anyway: the clock says "No sound", and the line says why. */
    @Test fun cameraRecordingWithoutSound() = camera(
        folder("Lake trip", false),
        ui = CameraUi(
            prefs = com.dragonsoath.hearthcamera.core.CameraPrefs(shoot = com.dragonsoath.hearthcamera.core.Shoot.VIDEO),
            recording = true, seconds = 12, sound = com.dragonsoath.hearthcamera.core.Sound.NOT_ALLOWED,
        ),
    )

    @Test fun cameraRecording() = camera(
        folder("Lake trip", false),
        ui = CameraUi(
            prefs = com.dragonsoath.hearthcamera.core.CameraPrefs(shoot = com.dragonsoath.hearthcamera.core.Shoot.VIDEO),
            recording = true, seconds = 75,
        ),
    )
}
