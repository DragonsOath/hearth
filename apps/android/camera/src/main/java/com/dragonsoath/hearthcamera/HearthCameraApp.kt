package com.dragonsoath.hearthcamera

import android.app.Application

class HearthCameraApp : Application() {
    override fun onCreate() {
        super.onCreate()
        if (Store(this).folders().isNotEmpty()) SyncWorker.schedule(this)
    }
}
