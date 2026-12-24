package com.dragonsoath.hearthcamera

import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.Matrix
import android.graphics.Paint
import android.location.Location
import android.location.LocationManager
import android.net.Uri
import android.provider.MediaStore
import android.util.Range
import androidx.camera.core.Camera
import androidx.camera.core.CameraInfo
import androidx.camera.core.CameraSelector
import androidx.camera.core.DynamicRange
import androidx.camera.core.FocusMeteringAction
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.core.ImageProxy
import androidx.camera.core.MeteringPoint
import androidx.camera.core.MirrorMode
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.extensions.ExtensionMode
import androidx.camera.extensions.ExtensionsManager
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.video.AudioStats
import androidx.camera.video.FallbackStrategy
import androidx.camera.video.MediaStoreOutputOptions
import androidx.camera.video.Quality
import androidx.camera.video.QualitySelector
import androidx.camera.video.Recorder
import androidx.camera.video.Recording
import androidx.camera.video.VideoCapture
import androidx.camera.video.VideoRecordEvent
import androidx.core.content.ContextCompat
import androidx.exifinterface.media.ExifInterface
import androidx.lifecycle.LifecycleOwner
import com.dragonsoath.hearthcamera.core.CameraPrefs
import com.dragonsoath.hearthcamera.core.Filter
import com.dragonsoath.hearthcamera.core.Flash
import com.dragonsoath.hearthcamera.core.Frame
import com.dragonsoath.hearthcamera.core.Ratio
import com.dragonsoath.hearthcamera.core.Shoot
import com.dragonsoath.hearthcamera.core.Mic
import com.dragonsoath.hearthcamera.core.VideoQuality
import com.google.common.util.concurrent.ListenableFuture
import kotlinx.coroutines.suspendCancellableCoroutine
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** What this phone's camera offers third-party apps (each control shows only where it works). */
data class CameraSupport(
    val modes: List<Shoot> = listOf(Shoot.PHOTO, Shoot.VIDEO),
    val hasFlash: Boolean = true,
    val canFlip: Boolean = true,
    val zoomMin: Float = 1f,
    val zoomMax: Float = 1f,
    val exposure: IntRange = 0..0,
    val exposureStep: Float = 0f,
    val qualities: List<VideoQuality> = listOf(VideoQuality.FHD),
    val fps60: Boolean = false,
    val stabilise: Boolean = false,
    /** The screen lights up for a selfie (front camera, no flash of its own). */
    val screenFlash: Boolean = false,
    /** A live look on the preview (Android 12 and later); the saved photo always gets it. */
    val liveFilters: Boolean = true,
)

suspend fun <T> ListenableFuture<T>.await(): T = suspendCancellableCoroutine { c ->
    addListener({ runCatching { get() }.fold({ c.resume(it) }, { c.resumeWithException(it) }) }, Runnable::run)
}

/**
 * The camera itself, on CameraX (round two, part D): preview, photos (with the maker's Night,
 * Portrait, HDR and Face retouch where it offers them to other apps) and video, bound for the
 * settings the person chose.
 */
class CameraEngine(private val context: Context) {
    private var provider: ProcessCameraProvider? = null
    private var extensions: ExtensionsManager? = null
    var camera: Camera? = null
        private set
    private var imageCapture: ImageCapture? = null
    private var videoCapture: VideoCapture<Recorder>? = null
    private val work = Executors.newSingleThreadExecutor()
    private val main get() = ContextCompat.getMainExecutor(context)

    suspend fun start() {
        if (provider != null) return
        val p = ProcessCameraProvider.getInstance(context).await()
        provider = p
        extensions = runCatching { ExtensionsManager.getInstanceAsync(context, p).await() }.getOrNull()
    }

    private fun base(front: Boolean) = if (front) CameraSelector.DEFAULT_FRONT_CAMERA else CameraSelector.DEFAULT_BACK_CAMERA

    private fun extensionOf(s: Shoot): Int? = when (s) {
        Shoot.NIGHT -> ExtensionMode.NIGHT
        Shoot.PORTRAIT -> ExtensionMode.BOKEH
        Shoot.HDR -> ExtensionMode.HDR
        Shoot.RETOUCH -> ExtensionMode.FACE_RETOUCH
        else -> null
    }

    /** What the chosen side's camera can do (asked before binding: CameraX marks that experimental). */
    @androidx.annotation.OptIn(androidx.camera.core.ExperimentalCameraInfo::class)
    fun support(front: Boolean): CameraSupport {
        val p = provider ?: return CameraSupport()
        val sel = base(front)
        if (!p.hasCamera(sel)) return CameraSupport(canFlip = false)
        val info: CameraInfo = p.getCameraInfo(sel)
        val ext = extensions
        val modes = listOf(Shoot.PHOTO, Shoot.VIDEO) + listOf(Shoot.NIGHT, Shoot.PORTRAIT, Shoot.HDR, Shoot.RETOUCH)
            .filter { m -> ext != null && runCatching { ext.isExtensionAvailable(sel, extensionOf(m)!!) }.getOrDefault(false) }
        val caps = Recorder.getVideoCapabilities(info)
        val qualities = caps.getSupportedQualities(DynamicRange.SDR)
        val zoom = info.zoomState.value
        val exposure = info.exposureState
        return CameraSupport(
            modes = modes,
            hasFlash = info.hasFlashUnit(),
            canFlip = p.hasCamera(base(!front)),
            zoomMin = zoom?.minZoomRatio ?: 1f,
            zoomMax = zoom?.maxZoomRatio ?: 1f,
            exposure = if (exposure.isExposureCompensationSupported) exposure.exposureCompensationRange.lower..exposure.exposureCompensationRange.upper else 0..0,
            exposureStep = exposure.exposureCompensationStep.toFloat(),
            qualities = listOfNotNull(
                VideoQuality.HD.takeIf { Quality.HD in qualities },
                VideoQuality.FHD.takeIf { Quality.FHD in qualities },
                VideoQuality.UHD.takeIf { Quality.UHD in qualities },
            ).ifEmpty { listOf(VideoQuality.FHD) },
            fps60 = info.supportedFrameRateRanges.any { it.upper >= 60 },
            stabilise = caps.isStabilizationSupported,
            screenFlash = front && !info.hasFlashUnit(),
            liveFilters = android.os.Build.VERSION.SDK_INT >= 31,
        )
    }

    /** Binds the camera for the person's settings; returns false when this phone can't. */
    fun bind(owner: LifecycleOwner, surface: Preview.SurfaceProvider, prefs: CameraPrefs, screenFlash: ImageCapture.ScreenFlash?): Boolean {
        val p = provider ?: return false
        val sel0 = base(prefs.front)
        val ext = extensionOf(prefs.shoot)
        val sel = if (ext != null && extensions?.isExtensionAvailable(sel0, ext) == true) extensions!!.getExtensionEnabledCameraSelector(sel0, ext) else sel0
        val ratio = if (prefs.ratio == Ratio.SIXTEEN_NINE || prefs.ratio == Ratio.FULL) AspectRatioStrategy.RATIO_16_9_FALLBACK_AUTO_STRATEGY else AspectRatioStrategy.RATIO_4_3_FALLBACK_AUTO_STRATEGY
        val rs = ResolutionSelector.Builder().setAspectRatioStrategy(ratio).build()
        val preview = Preview.Builder().setResolutionSelector(rs).build().also { it.surfaceProvider = surface }
        p.unbindAll()
        imageCapture = null
        videoCapture = null
        val support = support(prefs.front)
        return runCatching {
            camera = if (prefs.shoot == Shoot.VIDEO) {
                val quality = when (prefs.quality) { VideoQuality.HD -> Quality.HD; VideoQuality.FHD -> Quality.FHD; VideoQuality.UHD -> Quality.UHD }
                val recorder = Recorder.Builder().setQualitySelector(QualitySelector.from(quality, FallbackStrategy.lowerQualityOrHigherThan(Quality.SD))).build()
                val vb = VideoCapture.Builder(recorder).setMirrorMode(if (prefs.mirror) MirrorMode.MIRROR_MODE_ON_FRONT_ONLY else MirrorMode.MIRROR_MODE_OFF)
                if (prefs.fps60 && support.fps60) vb.setTargetFrameRate(Range(60, 60))
                if (prefs.stabilise && support.stabilise) vb.setVideoStabilizationEnabled(true)
                val v = vb.build()
                videoCapture = v
                p.bindToLifecycle(owner, sel, preview, v)
            } else {
                val ic = ImageCapture.Builder()
                    .setResolutionSelector(rs)
                    .setCaptureMode(ImageCapture.CAPTURE_MODE_MINIMIZE_LATENCY)
                    .setFlashMode(flashMode(prefs, support, screenFlash != null))
                    .build()
                if (screenFlash != null && support.screenFlash) ic.screenFlash = screenFlash
                imageCapture = ic
                p.bindToLifecycle(owner, sel, preview, ic)
            }
            if (prefs.shoot == Shoot.VIDEO) camera?.cameraControl?.enableTorch(prefs.flash == Flash.ON && support.hasFlash)
            true
        }.getOrDefault(false)
    }

    private fun flashMode(prefs: CameraPrefs, support: CameraSupport, screen: Boolean): Int = when {
        prefs.flash == Flash.OFF -> ImageCapture.FLASH_MODE_OFF
        support.screenFlash && screen -> ImageCapture.FLASH_MODE_SCREEN
        prefs.flash == Flash.ON -> ImageCapture.FLASH_MODE_ON
        else -> ImageCapture.FLASH_MODE_AUTO
    }

    fun setFlash(prefs: CameraPrefs, screen: Boolean) {
        val support = support(prefs.front)
        imageCapture?.flashMode = flashMode(prefs, support, screen)
        if (prefs.shoot == Shoot.VIDEO) camera?.cameraControl?.enableTorch(prefs.flash == Flash.ON && support.hasFlash)
    }

    fun zoom(ratio: Float) { camera?.cameraControl?.setZoomRatio(ratio) }

    /** Focus and light where tapped; held, it stays locked there until the next tap. */
    fun focus(point: MeteringPoint, lock: Boolean) {
        val b = FocusMeteringAction.Builder(point, FocusMeteringAction.FLAG_AF or FocusMeteringAction.FLAG_AE)
        if (lock) b.disableAutoCancel() else b.setAutoCancelDuration(5, TimeUnit.SECONDS)
        camera?.cameraControl?.startFocusAndMetering(b.build())
    }

    fun exposure(index: Int) { camera?.cameraControl?.setExposureCompensationIndex(index) }

    private fun values(relativePath: String, video: Boolean): ContentValues {
        val stamp = SimpleDateFormat("yyyyMMdd_HHmmss_SSS", Locale.US).format(Date())
        return ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, if (video) "VID_$stamp.mp4" else "IMG_$stamp.jpg")
            put(MediaStore.MediaColumns.MIME_TYPE, if (video) "video/mp4" else "image/jpeg")
            put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath)
        }
    }

    /**
     * Takes a photo into the folder. Natural and not square: saved straight from the camera (all its
     * details kept). With a look or 1:1: taken, turned upright, cut, coloured, then saved with its
     * date and place.
     */
    fun takePhoto(relativePath: String, prefs: CameraPrefs, location: Location?, done: (Uri?) -> Unit) {
        val ic = imageCapture ?: return done(null)
        val mirror = prefs.front && prefs.mirror
        if (prefs.filter == Filter.NATURAL && prefs.ratio != Ratio.SQUARE) {
            val meta = ImageCapture.Metadata().apply { isReversedHorizontal = mirror; this.location = location }
            val out = ImageCapture.OutputFileOptions.Builder(context.contentResolver, MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values(relativePath, false))
                .setMetadata(meta).build()
            ic.takePicture(out, main, object : ImageCapture.OnImageSavedCallback {
                override fun onImageSaved(r: ImageCapture.OutputFileResults) = done(r.savedUri)
                override fun onError(e: ImageCaptureException) = done(null)
            })
            return
        }
        ic.takePicture(work, object : ImageCapture.OnImageCapturedCallback() {
            override fun onCaptureSuccess(image: ImageProxy) {
                val uri = runCatching { saveProcessed(image, relativePath, prefs, mirror, location) }.getOrNull()
                image.close()
                main.execute { done(uri) }
            }
            override fun onError(e: ImageCaptureException) = main.execute { done(null) }
        })
    }

    private fun saveProcessed(image: ImageProxy, relativePath: String, prefs: CameraPrefs, mirror: Boolean, location: Location?): Uri? {
        var bmp: Bitmap = image.toBitmap()
        val turn = Matrix().apply {
            postRotate(image.imageInfo.rotationDegrees.toFloat())
            if (mirror) postScale(-1f, 1f)
        }
        bmp = Bitmap.createBitmap(bmp, 0, 0, bmp.width, bmp.height, turn, true)
        if (prefs.ratio == Ratio.SQUARE) {
            val (x, y, w, h) = Frame.square(bmp.width, bmp.height).toList()
            bmp = Bitmap.createBitmap(bmp, x, y, w, h)
        }
        if (prefs.filter != Filter.NATURAL) {
            val out = Bitmap.createBitmap(bmp.width, bmp.height, Bitmap.Config.ARGB_8888)
            Canvas(out).drawBitmap(bmp, 0f, 0f, Paint().apply { colorFilter = ColorMatrixColorFilter(ColorMatrix(prefs.filter.matrix)) })
            bmp = out
        }
        val r = context.contentResolver
        val uri = r.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values(relativePath, false).apply { put(MediaStore.MediaColumns.IS_PENDING, 1) }) ?: return null
        r.openOutputStream(uri)!!.use { bmp.compress(Bitmap.CompressFormat.JPEG, 95, it) }
        r.openFileDescriptor(uri, "rw")?.use { fd ->
            runCatching {
                val exif = ExifInterface(fd.fileDescriptor)
                exif.setAttribute(ExifInterface.TAG_DATETIME_ORIGINAL, SimpleDateFormat("yyyy:MM:dd HH:mm:ss", Locale.US).format(Date()))
                location?.let { exif.setGpsInfo(it) }
                exif.saveAttributes()
            }
        }
        r.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
        return uri
    }

    /**
     * Starts a video into the folder, with sound when the microphone is allowed ([sound]). Without
     * it CameraX records a file with no sound track at all, so the caller must say so on screen.
     * [mic] hears what the microphone is doing as the recording goes (silenced by the phone, failed).
     */
    @SuppressLint("MissingPermission")
    fun record(relativePath: String, sound: Boolean, location: Location?, mic: (Mic) -> Unit = {}, done: (Uri?) -> Unit): Recording? {
        val v = videoCapture ?: return null
        val out = MediaStoreOutputOptions.Builder(context.contentResolver, MediaStore.Video.Media.EXTERNAL_CONTENT_URI)
            .setContentValues(values(relativePath, true))
            .apply { location?.let { setLocation(it) } }
            .build()
        val pending = v.output.prepareRecording(context, out)
        if (sound) pending.withAudioEnabled()
        var last: Mic? = null
        return pending.start(main) { e ->
            if (sound && e !is VideoRecordEvent.Finalize) {
                val now = when (e.recordingStats.audioStats.audioState) {
                    AudioStats.AUDIO_STATE_ACTIVE -> Mic.ACTIVE
                    AudioStats.AUDIO_STATE_DISABLED -> Mic.OFF
                    AudioStats.AUDIO_STATE_SOURCE_SILENCED, AudioStats.AUDIO_STATE_MUTED -> Mic.SILENCED
                    else -> Mic.ERROR
                }
                if (now != last) { last = now; mic(now) }
            }
            if (e is VideoRecordEvent.Finalize) done(if (e.hasError()) null else e.outputResults.outputUri)
        }
    }

    fun stop() {
        provider?.unbindAll()
        camera = null
    }

    companion object {
        /** The phone's last known place, for the location tag (only when the person turned it on). */
        @SuppressLint("MissingPermission")
        fun lastPlace(context: Context): Location? {
            if (!Permissions.location(context)) return null
            val lm = context.getSystemService(LocationManager::class.java) ?: return null
            return lm.getProviders(true).mapNotNull { runCatching { lm.getLastKnownLocation(it) }.getOrNull() }.maxByOrNull { it.time }
        }
    }
}

/** The volume buttons take the photo while the camera is open (MainActivity passes them here). */
object VolumeShutter {
    var press: (() -> Unit)? = null
}
