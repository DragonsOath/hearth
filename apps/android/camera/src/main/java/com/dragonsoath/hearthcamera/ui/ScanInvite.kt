package com.dragonsoath.hearthcamera.ui

import android.Manifest
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.ImageAnalysis
import androidx.camera.view.CameraController
import androidx.camera.view.LifecycleCameraController
import androidx.camera.view.PreviewView
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import com.dragonsoath.hearthcamera.Permissions
import com.dragonsoath.hearthcamera.core.Invite
import com.dragonsoath.hearthcamera.core.Qr
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/** Scan the invite's QR code (from the invite page, or the screen of whoever invited them). */
@Composable
fun ScanInvite(allowPlain: Boolean, onInvite: (Invite) -> Unit, onCancel: () -> Unit) {
    val context = LocalContext.current
    var granted by remember { mutableStateOf(Permissions.camera(context)) }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted = it }
    if (!granted) {
        Page {
            Mark()
            Eyebrow("Scan the invite")
            Title("Allow the camera")
            Lead("To read the invite's QR code. Nothing is taken or kept.")
            Primary("Allow") { ask.launch(Manifest.permission.CAMERA) }
            TextButton(onCancel, Modifier.fillMaxWidth()) { Text("Back", color = Hearth.Muted) }
        }
        return
    }
    val owner = LocalLifecycleOwner.current
    val controller = remember {
        LifecycleCameraController(context).apply {
            setEnabledUseCases(CameraController.IMAGE_ANALYSIS)
            imageAnalysisBackpressureStrategy = ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST
        }
    }
    DisposableEffect(owner) {
        val worker = Executors.newSingleThreadExecutor()
        val found = AtomicBoolean(false)
        val main = ContextCompat.getMainExecutor(context)
        controller.setImageAnalysisAnalyzer(worker) { image ->
            try {
                if (!found.get()) {
                    val plane = image.planes[0]
                    val buffer = plane.buffer
                    // The last row can be shorter than the stride: pad, so the reader has whole rows.
                    val luma = ByteArray(plane.rowStride * image.height)
                    buffer.rewind()
                    buffer.get(luma, 0, minOf(buffer.remaining(), luma.size))
                    Qr.invite(luma, plane.rowStride, image.width, image.height, allowPlain)?.let { invite ->
                        if (found.compareAndSet(false, true)) main.execute { onInvite(invite) }
                    }
                }
            } finally {
                image.close()
            }
        }
        controller.bindToLifecycle(owner)
        onDispose {
            controller.clearImageAnalysisAnalyzer()
            controller.unbind()
            worker.shutdown()
        }
    }
    Box(Modifier.fillMaxSize().background(Color.Black)) {
        AndroidView({ PreviewView(it).apply { this.controller = controller; scaleType = PreviewView.ScaleType.FILL_CENTER } }, Modifier.fillMaxSize())
        Box(Modifier.align(Alignment.Center).size(240.dp).border(3.dp, Hearth.Ember, RoundedCornerShape(24.dp)))
        Column(
            Modifier.align(Alignment.TopCenter).statusBarsPadding().padding(24.dp).fillMaxWidth()
                .background(Color(0xB0000000), RoundedCornerShape(16.dp)).padding(16.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text("Point at the invite's QR code", color = Color.White, fontSize = 18.sp, textAlign = TextAlign.Center)
            Text("It opens by itself once it's read.", color = Color(0xFFD8CFC4), fontSize = 14.sp, textAlign = TextAlign.Center)
        }
        Column(
            Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(24.dp),
            verticalArrangement = Arrangement.Center,
        ) {
            TextButton(onCancel) { Text("Cancel", color = Color.White, fontSize = 17.sp) }
        }
    }
}
