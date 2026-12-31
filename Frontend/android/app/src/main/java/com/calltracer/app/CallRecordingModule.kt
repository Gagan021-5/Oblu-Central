package com.calltracer.app

import android.Manifest
import android.content.ComponentName
import android.content.ContentUris
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.PowerManager
import android.provider.MediaStore
import android.provider.Settings
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.File

class CallRecordingModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  private var mediaPlayer: MediaPlayer? = null
  private var isPrepared = false
  private var isPreparing = false
  private var currentAudioUrl: String? = null
  private var lastError: String? = null

  override fun getName(): String = "CallRecordingScanner"

  @ReactMethod
  fun playAudio(url: String, authToken: String?, promise: Promise) {
    try {
      if (mediaPlayer != null && isPrepared && currentAudioUrl == url) {
        if (!mediaPlayer!!.isPlaying) {
          mediaPlayer!!.start()
        }
        promise.resolve(true)
        return
      }

      stopMediaPlayerInternal()
      currentAudioUrl = url
      isPrepared = false
      isPreparing = true
      lastError = null

      val mp = MediaPlayer().apply {
        setAudioAttributes(
          AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()
        )
        val headers = HashMap<String, String>()
        val isPresignedS3 = url.contains("amazonaws.com", ignoreCase = true) ||
          url.contains("X-Amz-Signature", ignoreCase = true)
        if (!authToken.isNullOrEmpty() && !isPresignedS3) {
          headers["Authorization"] = "Bearer $authToken"
        }
        setDataSource(reactContext, Uri.parse(url), headers)
        setOnPreparedListener { player ->
          isPrepared = true
          isPreparing = false
          player.start()
        }
        setOnCompletionListener { player ->
          try {
            player.seekTo(0)
          } catch (_: Exception) {
          }
        }
        setOnErrorListener { _, what, extra ->
          isPrepared = false
          isPreparing = false
          lastError = "Playback error ($what/$extra)"
          true
        }
        prepareAsync()
      }
      mediaPlayer = mp
      promise.resolve(true)
    } catch (e: Exception) {
      isPrepared = false
      isPreparing = false
      lastError = e.message ?: "Failed to load audio"
      promise.reject("AUDIO_ERROR", lastError, e)
    }
  }

  @ReactMethod
  fun pauseAudio(promise: Promise) {
    try {
      if (mediaPlayer != null && isPrepared && mediaPlayer!!.isPlaying) {
        mediaPlayer!!.pause()
      }
      promise.resolve(true)
    } catch (e: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun seekAudio(seconds: Double, promise: Promise) {
    try {
      if (mediaPlayer != null && isPrepared) {
        val ms = maxOf(0, (seconds * 1000).toInt())
        mediaPlayer!!.seekTo(ms)
      }
      promise.resolve(true)
    } catch (e: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun setAudioSpeed(rate: Double, promise: Promise) {
    try {
      if (mediaPlayer != null && isPrepared && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        val params = mediaPlayer!!.playbackParams
        params.speed = rate.toFloat()
        mediaPlayer!!.playbackParams = params
      }
      promise.resolve(true)
    } catch (e: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun getAudioStatus(promise: Promise) {
    try {
      val map = Arguments.createMap()
      val mp = mediaPlayer
      if (mp != null && isPrepared) {
        map.putBoolean("playing", mp.isPlaying)
        map.putDouble("currentTime", mp.currentPosition / 1000.0)
        map.putDouble("duration", maxOf(0, mp.duration) / 1000.0)
        map.putBoolean("loading", false)
      } else {
        map.putBoolean("playing", false)
        map.putDouble("currentTime", 0.0)
        map.putDouble("duration", 0.0)
        map.putBoolean("loading", isPreparing)
      }
      if (lastError != null) {
        map.putString("error", lastError)
      }
      promise.resolve(map)
    } catch (e: Exception) {
      val map = Arguments.createMap()
      map.putBoolean("playing", false)
      map.putDouble("currentTime", 0.0)
      map.putDouble("duration", 0.0)
      map.putBoolean("loading", false)
      promise.resolve(map)
    }
  }

  @ReactMethod
  fun stopAudio(promise: Promise) {
    stopMediaPlayerInternal()
    promise.resolve(true)
  }

  private fun stopMediaPlayerInternal() {
    isPrepared = false
    isPreparing = false
    currentAudioUrl = null
    try {
      mediaPlayer?.stop()
    } catch (_: Exception) {
    }
    try {
      mediaPlayer?.release()
    } catch (_: Exception) {
    }
    mediaPlayer = null
  }

  private fun hasAudioPermission(): Boolean {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && Environment.isExternalStorageManager()) {
      return true
    }
    val perm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      Manifest.permission.READ_MEDIA_AUDIO
    } else {
      Manifest.permission.READ_EXTERNAL_STORAGE
    }
    return ContextCompat.checkSelfPermission(reactContext, perm) ==
      PackageManager.PERMISSION_GRANTED
  }

  @ReactMethod
  fun hasAllFilesAccess(promise: Promise) {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        promise.resolve(Environment.isExternalStorageManager())
      } else {
        promise.resolve(true)
      }
    } catch (_: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun openAllFilesAccessSettings(promise: Promise) {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        val intent = Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION).apply {
          data = Uri.parse("package:${reactContext.packageName}")
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        reactContext.startActivity(intent)
        promise.resolve(true)
        return
      }
      promise.resolve(true)
    } catch (_: Exception) {
      try {
        val fallback = Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION).apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        reactContext.startActivity(fallback)
        promise.resolve(true)
      } catch (_: Exception) {
        try {
          val appInfo = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
            data = Uri.parse("package:${reactContext.packageName}")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          }
          reactContext.startActivity(appInfo)
          promise.resolve(true)
        } catch (_: Exception) {
          promise.resolve(false)
        }
      }
    }
  }

  private fun guessMimeType(name: String): String {
    val lower = name.lowercase()
    return when {
      lower.endsWith(".m4a") || lower.endsWith(".mp4") -> "audio/mp4"
      lower.endsWith(".mp3") -> "audio/mpeg"
      lower.endsWith(".amr") -> "audio/amr"
      lower.endsWith(".awb") -> "audio/amr-wb"
      lower.endsWith(".wav") -> "audio/wav"
      lower.endsWith(".aac") -> "audio/aac"
      lower.endsWith(".ogg") -> "audio/ogg"
      lower.endsWith(".opus") -> "audio/ogg"
      lower.endsWith(".3gp") -> "audio/3gpp"
      lower.endsWith(".flac") -> "audio/flac"
      else -> "audio/mp4"
    }
  }

  private fun isAudioFile(name: String): Boolean {
    val lower = name.lowercase()
    return lower.endsWith(".m4a") ||
      lower.endsWith(".mp3") ||
      lower.endsWith(".amr") ||
      lower.endsWith(".awb") ||
      lower.endsWith(".wav") ||
      lower.endsWith(".aac") ||
      lower.endsWith(".ogg") ||
      lower.endsWith(".3gp") ||
      lower.endsWith(".opus") ||
      lower.endsWith(".flac")
  }

  private fun isLikelyCallRecordingPath(pathOrName: String): Boolean {
    val lower = pathOrName.lowercase()
    if (
      lower.contains("whatsapp") ||
      lower.contains("telegram") ||
      lower.contains("/ringtones/") ||
      lower.contains("/notifications/") ||
      lower.contains("/alarms/") ||
      lower.contains("/podcasts/")
    ) {
      return lower.contains("call")
    }
    return lower.contains("call") ||
      lower.contains("record") ||
      lower.contains("sound_recorder") ||
      lower.contains("phonerecord") ||
      lower.contains("callrec") ||
      lower.contains("voice") ||
      lower.contains("acr") ||
      lower.contains("cube")
  }

  private fun collectAudioFilesRecursively(
    dir: File,
    sinceMs: Long,
    depth: Int,
    out: MutableList<File>
  ) {
    if (depth > 3 || !dir.exists() || !dir.isDirectory) return
    val children = dir.listFiles() ?: return
    for (child in children) {
      if (child.isDirectory) {
        if (!child.name.startsWith(".")) {
          collectAudioFilesRecursively(child, sinceMs, depth + 1, out)
        }
      } else if (child.isFile && child.length() > 1024 && isAudioFile(child.name)) {
        if (child.lastModified() >= sinceMs) {
          out.add(child)
        }
      }
    }
  }

  @ReactMethod
  fun saveSyncConfig(
    accessToken: String,
    refreshToken: String,
    apiBaseUrl: String,
    lastSyncMs: Double
  ) {
    try {
      val prefs = reactContext.getSharedPreferences(
        CallSyncWorker.PREFS_NAME,
        Context.MODE_PRIVATE
      )
      val editor = prefs.edit()
        .putString(CallSyncWorker.KEY_ACCESS_TOKEN, accessToken)
        .putString(CallSyncWorker.KEY_REFRESH_TOKEN, refreshToken)
        .putString(CallSyncWorker.KEY_API_BASE_URL, apiBaseUrl)
      if (lastSyncMs > 0) {
        val current = prefs.getLong(CallSyncWorker.KEY_LAST_SYNC_MS, 0L)
        if (lastSyncMs.toLong() > current) {
          editor.putLong(CallSyncWorker.KEY_LAST_SYNC_MS, lastSyncMs.toLong())
        }
      }
      editor.apply()
      CallSyncWorker.ensurePeriodic(reactContext)
    } catch (_: Exception) {
    }
  }

  @ReactMethod
  fun getReliabilityStatus(promise: Promise) {
    try {
      val map = Arguments.createMap()
      val pm = reactContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
      val ignoringBattery = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && pm != null) {
        pm.isIgnoringBatteryOptimizations(reactContext.packageName)
      } else {
        true
      }
      val canDrawOverlays = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        Settings.canDrawOverlays(reactContext)
      } else {
        true
      }
      map.putBoolean("ignoringBatteryOptimizations", ignoringBattery)
      map.putBoolean("canDrawOverlays", canDrawOverlays)
      map.putBoolean("hasAudioStoragePermission", hasAudioPermission())
      promise.resolve(map)
    } catch (e: Exception) {
      promise.reject("STATUS_ERROR", e.message, e)
    }
  }

  @ReactMethod
  fun requestBatteryOptimizationExemption(promise: Promise) {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        val pm = reactContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
        if (pm != null && !pm.isIgnoringBatteryOptimizations(reactContext.packageName)) {
          val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
            data = Uri.parse("package:${reactContext.packageName}")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          }
          reactContext.startActivity(intent)
        }
      }
      promise.resolve(true)
    } catch (e: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun requestOverlayPermission(promise: Promise) {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(reactContext)) {
        val intent = Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION).apply {
          data = Uri.parse("package:${reactContext.packageName}")
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        reactContext.startActivity(intent)
      }
      promise.resolve(true)
    } catch (e: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun clearSyncConfig() {
    try {
      reactContext.getSharedPreferences(CallSyncWorker.PREFS_NAME, Context.MODE_PRIVATE)
        .edit()
        .clear()
        .apply()
      CallSyncWorker.cancelAll(reactContext)
    } catch (_: Exception) {
    }
  }

  @ReactMethod
  fun findRecentRecordings(sinceTimestampMs: Double, promise: Promise) {
    try {
      val results = Arguments.createArray()
      if (!hasAudioPermission()) {
        promise.resolve(results)
        return
      }

      val seenPaths = HashSet<String>()
      val sinceSec = (sinceTimestampMs / 1000.0).toLong()

      // 1. Query MediaStore.Audio (most reliable across Android 10-15)
      try {
        val projection = mutableListOf(
          MediaStore.Audio.Media._ID,
          MediaStore.Audio.Media.DISPLAY_NAME,
          MediaStore.Audio.Media.DATA,
          MediaStore.Audio.Media.DATE_MODIFIED,
          MediaStore.Audio.Media.SIZE,
          MediaStore.Audio.Media.MIME_TYPE
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          projection.add(MediaStore.Audio.Media.RELATIVE_PATH)
        }
        val selection = "${MediaStore.Audio.Media.DATE_MODIFIED} >= ?"
        val selectionArgs = arrayOf(sinceSec.toString())
        val sortOrder = "${MediaStore.Audio.Media.DATE_MODIFIED} DESC"

        reactContext.contentResolver.query(
          MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
          projection.toTypedArray(),
          selection,
          selectionArgs,
          sortOrder
        )?.use { cursor ->
          val idCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media._ID)
          val nameCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DISPLAY_NAME)
          val dataCol = cursor.getColumnIndex(MediaStore.Audio.Media.DATA)
          val relCol = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            cursor.getColumnIndex(MediaStore.Audio.Media.RELATIVE_PATH)
          } else -1
          val modCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DATE_MODIFIED)
          val sizeCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.SIZE)
          val mimeCol = cursor.getColumnIndex(MediaStore.Audio.Media.MIME_TYPE)

          var count = 0
          while (cursor.moveToNext() && count < 200) {
            val id = cursor.getLong(idCol)
            val name = cursor.getString(nameCol) ?: continue
            val dataPath = if (dataCol >= 0) cursor.getString(dataCol) ?: "" else ""
            val relPath = if (relCol >= 0) cursor.getString(relCol) ?: "" else ""
            val modSec = cursor.getLong(modCol)
            val size = cursor.getLong(sizeCol)
            val mime = if (mimeCol >= 0) cursor.getString(mimeCol) else null

            if (size <= 1024) continue
            if (!isLikelyCallRecordingPath("$relPath/$dataPath/$name")) continue

            val contentUri = ContentUris.withAppendedId(
              MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
              id
            ).toString()

            val dedupeKey = if (dataPath.isNotEmpty()) dataPath else contentUri
            if (seenPaths.add(dedupeKey)) {
              val map = Arguments.createMap()
              map.putString("uri", contentUri)
              map.putString("name", name)
              map.putDouble("size", size.toDouble())
              map.putDouble("lastModifiedMs", (modSec * 1000L).toDouble())
              map.putString("mimeType", mime ?: guessMimeType(name))
              results.pushMap(map)
              count++
            }
          }
        }
      } catch (_: Exception) {
        // Fallback to direct folder scan below
      }

      // 2. Direct recursive scan of common OEM dialer call recording directories
      val root = Environment.getExternalStorageDirectory()
      val candidateDirs = listOf(
        "Recordings/Call",
        "Recordings/Call Recordings",
        "Recordings/Record/Call",
        "Recordings/Standard Recordings",
        "Recordings/Voice Recorder",
        "Recordings/Sound Recorder",
        "Recordings",
        "MIUI/sound_recorder/call_rec",
        "Recordings/MIUI/sound_recorder/call_rec",
        "CallRecordings",
        "CallRecord",
        "Sounds/CallRecordings",
        "Sounds/Call",
        "Sounds",
        "Music/Recordings/Call Recordings",
        "Music/Call Recordings",
        "Record/Call",
        "Record/PhoneRecord",
        "SoundRecorder/Call",
        "SoundRecorder",
        "Recorder/Call",
        "Recorder",
        "Audio/CallRecordings",
        "PhoneRecord",
        "Call",
        "CubeCallRecorder/All",
        "ACRCalls",
        "CallRecorder"
      )

      for (rel in candidateDirs) {
        val dir = File(root, rel)
        if (!dir.exists() || !dir.isDirectory) continue
        val files = mutableListOf<File>()
        collectAudioFilesRecursively(dir, sinceTimestampMs.toLong(), 0, files)
        for (file in files) {
          if (seenPaths.add(file.absolutePath)) {
            val map = Arguments.createMap()
            map.putString("uri", Uri.fromFile(file).toString())
            map.putString("name", file.name)
            map.putDouble("size", file.length().toDouble())
            map.putDouble("lastModifiedMs", file.lastModified().toDouble())
            map.putString("mimeType", guessMimeType(file.name))
            results.pushMap(map)
          }
        }
      }

      promise.resolve(results)
    } catch (e: Exception) {
      promise.reject("SCAN_ERROR", e.message, e)
    }
  }

  private fun isWhatsAppNotificationAccessGranted(): Boolean {
    return try {
      val enabledListeners = Settings.Secure.getString(
        reactContext.contentResolver,
        "enabled_notification_listeners"
      ) ?: return false
      val cn = ComponentName(reactContext, WhatsAppCallListenerService::class.java)
      val flat = cn.flattenToString()
      val shortFlat = cn.flattenToShortString()
      enabledListeners.split(":").any { item ->
        val trimmed = item.trim()
        trimmed.equals(flat, ignoreCase = true) ||
          trimmed.equals(shortFlat, ignoreCase = true) ||
          trimmed.contains("WhatsAppCallListenerService")
      }
    } catch (_: Exception) {
      false
    }
  }

  @ReactMethod
  fun isNotificationListenerEnabled(promise: Promise) {
    promise.resolve(isWhatsAppNotificationAccessGranted())
  }

  @ReactMethod
  fun getWhatsAppListenerStatus(promise: Promise) {
    try {
      val prefs = reactContext.getSharedPreferences(CallSyncWorker.PREFS_NAME, Context.MODE_PRIVATE)
      val map = Arguments.createMap()
      map.putBoolean("enabled", isWhatsAppNotificationAccessGranted())
      map.putInt(
        "pendingCount",
        WhatsAppCallListenerService.popOrPeekQueue(reactContext).length()
      )
      map.putString(
        "lastEvent",
        prefs.getString(WhatsAppCallListenerService.KEY_WA_LAST_EVENT, "") ?: ""
      )
      map.putString(
        "lastSyncStatus",
        prefs.getString(CallSyncWorker.KEY_WA_LAST_SYNC_STATUS, "") ?: ""
      )
      map.putBoolean(
        "hasAuthToken",
        !prefs.getString(CallSyncWorker.KEY_ACCESS_TOKEN, null).isNullOrEmpty()
      )
      promise.resolve(map)
    } catch (e: Exception) {
      promise.reject("WA_STATUS_ERROR", e.message, e)
    }
  }

  @ReactMethod
  fun openNotificationListenerSettings(promise: Promise) {
    try {
      val intent = Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      reactContext.startActivity(intent)
      promise.resolve(true)
    } catch (e: Exception) {
      try {
        val fallback = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
          data = Uri.parse("package:${reactContext.packageName}")
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        reactContext.startActivity(fallback)
        promise.resolve(true)
      } catch (_: Exception) {
        promise.resolve(false)
      }
    }
  }

  @ReactMethod
  fun openAppInfoSettings(promise: Promise) {
    try {
      val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
        data = Uri.parse("package:${reactContext.packageName}")
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      reactContext.startActivity(intent)
      promise.resolve(true)
    } catch (_: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun syncWhatsAppLogsNow(promise: Promise) {
    Thread {
      try {
        val (ok, synced) = CallSyncWorker.flushWhatsAppQueueNow(reactContext)
        val remaining = WhatsAppCallListenerService.popOrPeekQueue(reactContext).length()
        if (!ok && remaining > 0) {
          CallSyncWorker.enqueueWhatsAppSync(reactContext)
        }
        val map = Arguments.createMap()
        map.putBoolean("ok", ok)
        map.putInt("synced", synced)
        map.putInt("pendingCount", remaining)
        promise.resolve(map)
      } catch (e: Exception) {
        promise.reject("WA_SYNC_ERROR", e.message, e)
      }
    }.start()
  }
}
