// Hearth for Android: a window into your Hearth (docs/design/ONE_ACCOUNT.md, phase 6), and
// Hearth Camera, the camera and sharing app for people invited to a Shared Vault folder.
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}
rootProject.name = "hearth-android"
include(":app")
include(":camera")
