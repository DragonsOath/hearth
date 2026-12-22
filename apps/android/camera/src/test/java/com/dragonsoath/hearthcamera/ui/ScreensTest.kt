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

    private fun camera(current: Folder, notes: List<String> = emptyList()) = paparazzi.snapshot {
        val family = folder("Family", true)
        HearthTheme {
            CameraLayout(
                CameraState(current, family, listOf(family, folder("Lake trip", false)), false, "All sent", notes, emptyMap(), null),
                CameraActions({}, {}, {}, {}, {}, {}, {}),
                preview = {
                    androidx.compose.foundation.layout.Box(
                        androidx.compose.ui.Modifier.fillMaxSize().background(
                            androidx.compose.ui.graphics.Brush.verticalGradient(listOf(androidx.compose.ui.graphics.Color(0xFF3A5F7A), androidx.compose.ui.graphics.Color(0xFF6E8B5A), androidx.compose.ui.graphics.Color(0xFF2E3A22))),
                        ),
                    )
                },
                video = false, setVideo = {}, recording = false, flash = false, onShoot = {}, onFlip = {},
            )
        }
    }

    @Test fun cameraInAnEvent() = camera(folder("Lake trip", false))

    /** A folder made with the +: its own colour, and "Who can see this" under the label. */
    @Test fun cameraInAFolderTheyMade() = camera(folder("Beach day", false).copy(color = "sky", mine = true))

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
}
