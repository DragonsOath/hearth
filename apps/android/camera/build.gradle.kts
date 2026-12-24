import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    // Screenshots of the screens, drawn on the computer (no phone needed): ./gradlew :camera:recordPaparazziDebug
    id("app.cash.paparazzi")
}

// Hearth Camera: the camera and sharing app for people a Hearth owner invites to a Shared Vault
// folder. One app built and signed by Dragon's Oath, the same for every Hearth: the invite carries
// the address of the Hearth it belongs to. Signed like the Hearth app (app/build.gradle.kts).
val signing = Properties().apply {
    val f = rootProject.file("signing.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
fun secret(name: String, env: String): String? = signing.getProperty(name) ?: System.getenv(env)

android {
    namespace = "com.dragonsoath.hearthcamera"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.dragonsoath.hearthcamera"
        // Android 10: Pictures/Hearth Shared works through MediaStore with a relative path.
        minSdk = 29
        targetSdk = 35
        versionCode = (System.getenv("HEARTH_VERSION_CODE") ?: "1").toInt()
        versionName = System.getenv("HEARTH_VERSION") ?: "0.0.1"
    }

    signingConfigs {
        val store = secret("storeFile", "HEARTH_KEYSTORE")
        if (store != null) {
            create("release") {
                storeFile = file(store)
                storePassword = secret("storePassword", "HEARTH_KEYSTORE_PASSWORD")
                keyAlias = secret("keyAlias", "HEARTH_KEY_ALIAS")
                keyPassword = secret("keyPassword", "HEARTH_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfigs.findByName("release")?.let { signingConfig = it }
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        buildConfig = true
        compose = true
    }
    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

dependencies {
    val camerax = "1.4.1"
    implementation(platform("androidx.compose:compose-bom:2024.12.01"))
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.camera:camera-core:$camerax")
    implementation("androidx.camera:camera-camera2:$camerax")
    implementation("androidx.camera:camera-lifecycle:$camerax")
    implementation("androidx.camera:camera-view:$camerax")
    implementation("androidx.camera:camera-video:$camerax")
    // Night, Portrait, HDR and Face retouch, where the phone's maker offers them to other apps.
    implementation("androidx.camera:camera-extensions:$camerax")
    // A filtered or square photo keeps its date and place when it is saved again.
    implementation("androidx.exifinterface:exifinterface:1.3.7")
    implementation("androidx.work:work-runtime-ktx:2.10.0")
    // Plays the folder's videos straight from the vault, with the person's key on each request.
    // (1.8 is the newest that builds against Android 15's SDK, which this app compiles with.)
    implementation("androidx.media3:media3-exoplayer:1.8.0")
    // Reads an invite's QR code (pure Java, no Google services needed).
    implementation("com.google.zxing:core:3.5.3")

    testImplementation("junit:junit:4.13.2")
    // Android's own org.json is only a stub in unit tests: the real one, for the core's tests.
    testImplementation("org.json:json:20240303")
}
