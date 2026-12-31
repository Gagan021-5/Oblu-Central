package com.calltracer.app

import android.Manifest
import android.content.ContentUris
import android.content.Context
import android.content.pm.PackageManager
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.CallLog
import android.provider.MediaStore
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.Data
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import org.json.JSONArray
import org.json.JSONObject
import java.io.DataOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteOrder
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.TimeUnit

class CallSyncWorker(
  private val appContext: Context,
  params: WorkerParameters
) : Worker(appContext, params) {

  companion object {
    const val PREFS_NAME = "call_sync_prefs"
    const val KEY_ACCESS_TOKEN = "access_token"
    const val KEY_REFRESH_TOKEN = "refresh_token"
    const val KEY_API_BASE_URL = "api_base_url"
    const val KEY_LAST_SYNC_MS = "last_sync_ms"
    const val KEY_FALLBACK_AUDIO_PATH = "fallback_audio_path"
    const val KEY_WHATSAPP_ONLY = "whatsapp_only"
    const val KEY_WA_LAST_SYNC_STATUS = "whatsapp_last_sync_status"

    private const val ONE_TIME_WORK_NAME = "oblu_call_end_sync"
    private const val WA_SYNC_WORK_NAME = "oblu_wa_call_sync"
    private const val REC_RETRY_WORK_NAME = "oblu_call_rec_retry"
    private const val PERIODIC_WORK_NAME = "oblu_call_periodic_sync"
    private val waFlushLock = Any()

    fun flushWhatsAppQueueNow(context: Context): Pair<Boolean, Int> {
      synchronized(waFlushLock) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        var accessToken = prefs.getString(KEY_ACCESS_TOKEN, null)
        val refreshToken = prefs.getString(KEY_REFRESH_TOKEN, null)
        val apiBaseUrl = (prefs.getString(KEY_API_BASE_URL, null) ?: "http://13.126.98.201/api")
          .trimEnd('/')

        val queue = WhatsAppCallListenerService.popOrPeekQueue(context)
        if (queue.length() == 0) {
          return Pair(true, 0)
        }
        if (accessToken.isNullOrEmpty() && !refreshToken.isNullOrEmpty()) {
          accessToken = refreshTokenStatic(apiBaseUrl, refreshToken)
          if (!accessToken.isNullOrEmpty()) {
            prefs.edit().putString(KEY_ACCESS_TOKEN, accessToken).apply()
          }
        }
        if (accessToken.isNullOrEmpty()) {
          prefs.edit().putString(KEY_WA_LAST_SYNC_STATUS, "no_token").apply()
          return Pair(false, 0)
        }

        var syncedTotal = 0
        while (true) {
          val curQueue = WhatsAppCallListenerService.popOrPeekQueue(context)
          if (curQueue.length() == 0) break
          val count = minOf(50, curQueue.length())
          val batch = JSONArray()
          for (i in 0 until count) {
            batch.put(curQueue.get(i))
          }
          val payload = JSONObject().put("call_logs", batch).toString()
          var code = postJsonStatic("$apiBaseUrl/call-logs/sync/", payload, accessToken)

          if (code == 401 && !refreshToken.isNullOrEmpty()) {
            val refreshed = refreshTokenStatic(apiBaseUrl, refreshToken)
            if (!refreshed.isNullOrEmpty()) {
              accessToken = refreshed
              prefs.edit().putString(KEY_ACCESS_TOKEN, accessToken).apply()
              code = postJsonStatic("$apiBaseUrl/call-logs/sync/", payload, accessToken)
            }
          }

          if (code in 200..299) {
            WhatsAppCallListenerService.removeSyncedCount(context, count)
            syncedTotal += count
          } else {
            prefs.edit().putString(KEY_WA_LAST_SYNC_STATUS, "http_$code").apply()
            return Pair(false, syncedTotal)
          }
        }
        prefs.edit().putString(KEY_WA_LAST_SYNC_STATUS, "ok:$syncedTotal").apply()
        return Pair(true, syncedTotal)
      }
    }

    private fun postJsonStatic(urlStr: String, body: String, token: String?): Int {
      var conn: HttpURLConnection? = null
      return try {
        conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
          requestMethod = "POST"
          connectTimeout = 15000
          readTimeout = 20000
          doOutput = true
          setRequestProperty("Content-Type", "application/json")
          if (!token.isNullOrEmpty()) {
            setRequestProperty("Authorization", "Bearer $token")
          }
        }
        OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
          writer.write(body)
          writer.flush()
        }
        conn.responseCode
      } catch (_: Exception) {
        -1
      } finally {
        conn?.disconnect()
      }
    }

    private fun refreshTokenStatic(apiBaseUrl: String, refreshToken: String): String? {
      var conn: HttpURLConnection? = null
      return try {
        val body = JSONObject().put("refresh", refreshToken).toString()
        conn = (URL("$apiBaseUrl/auth/refresh/").openConnection() as HttpURLConnection).apply {
          requestMethod = "POST"
          connectTimeout = 15000
          readTimeout = 15000
          doOutput = true
          setRequestProperty("Content-Type", "application/json")
        }
        OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
          writer.write(body)
          writer.flush()
        }
        if (conn.responseCode in 200..299) {
          val respText = conn.inputStream.bufferedReader().use { it.readText() }
          val json = JSONObject(respText)
          json.optString("access", "").takeIf { it.isNotEmpty() }
        } else {
          null
        }
      } catch (_: Exception) {
        null
      } finally {
        conn?.disconnect()
      }
    }

    fun enqueueWhatsAppSync(context: Context) {
      val constraints = Constraints.Builder()
        .setRequiredNetworkType(NetworkType.CONNECTED)
        .build()

      val work = OneTimeWorkRequestBuilder<CallSyncWorker>()
        .setConstraints(constraints)
        .setInputData(Data.Builder().putBoolean(KEY_WHATSAPP_ONLY, true).build())
        .build()

      WorkManager.getInstance(context).enqueueUniqueWork(
        WA_SYNC_WORK_NAME,
        ExistingWorkPolicy.REPLACE,
        work
      )
    }

    fun enqueueRecordingRetry(context: Context, delaySeconds: Long = 45) {
      val constraints = Constraints.Builder()
        .setRequiredNetworkType(NetworkType.CONNECTED)
        .build()

      val work = OneTimeWorkRequestBuilder<CallSyncWorker>()
        .setConstraints(constraints)
        .setInitialDelay(delaySeconds, TimeUnit.SECONDS)
        .build()

      WorkManager.getInstance(context).enqueueUniqueWork(
        REC_RETRY_WORK_NAME,
        ExistingWorkPolicy.KEEP,
        work
      )
    }

    fun enqueueImmediate(
      context: Context,
      delaySeconds: Long = 0,
      fallbackAudioPath: String? = null
    ) {
      val constraints = Constraints.Builder()
        .setRequiredNetworkType(NetworkType.CONNECTED)
        .build()

      val builder = OneTimeWorkRequestBuilder<CallSyncWorker>()
        .setConstraints(constraints)

      if (!fallbackAudioPath.isNullOrEmpty()) {
        builder.setInputData(
          Data.Builder().putString(KEY_FALLBACK_AUDIO_PATH, fallbackAudioPath).build()
        )
      }

      if (delaySeconds > 0) {
        builder.setInitialDelay(delaySeconds, TimeUnit.SECONDS)
      }

      WorkManager.getInstance(context).enqueueUniqueWork(
        ONE_TIME_WORK_NAME,
        ExistingWorkPolicy.REPLACE,
        builder.build()
      )
    }

    fun ensurePeriodic(context: Context) {
      val constraints = Constraints.Builder()
        .setRequiredNetworkType(NetworkType.CONNECTED)
        .build()

      val periodic = PeriodicWorkRequestBuilder<CallSyncWorker>(15, TimeUnit.MINUTES)
        .setConstraints(constraints)
        .build()

      WorkManager.getInstance(context).enqueueUniquePeriodicWork(
        PERIODIC_WORK_NAME,
        ExistingPeriodicWorkPolicy.KEEP,
        periodic
      )
    }

    fun cancelAll(context: Context) {
      WorkManager.getInstance(context).cancelUniqueWork(ONE_TIME_WORK_NAME)
      WorkManager.getInstance(context).cancelUniqueWork(PERIODIC_WORK_NAME)
    }
  }

  override fun doWork(): Result {
    val prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    var accessToken = prefs.getString(KEY_ACCESS_TOKEN, null) ?: return Result.success()
    val refreshToken = prefs.getString(KEY_REFRESH_TOKEN, null)
    val apiBaseUrl = (prefs.getString(KEY_API_BASE_URL, null) ?: "http://13.126.98.201/api")
      .trimEnd('/')

    // Isolated WhatsApp Business call-log queue flush (no audio recording, no READ_CALL_LOG required)
    val (waSyncedOk, _) = flushWhatsAppQueueNow(appContext)
    accessToken = prefs.getString(KEY_ACCESS_TOKEN, accessToken) ?: accessToken

    val whatsappOnly = inputData.getBoolean(KEY_WHATSAPP_ONLY, false)
    if (whatsappOnly) {
      return if (waSyncedOk) Result.success() else Result.retry()
    }

    if (ContextCompat.checkSelfPermission(
        appContext,
        Manifest.permission.READ_CALL_LOG
      ) != PackageManager.PERMISSION_GRANTED
    ) {
      return if (waSyncedOk) Result.success() else Result.retry()
    }

    val lastSyncMs = prefs.getLong(KEY_LAST_SYNC_MS, 0L)

    val logs = readNewCallLogs(lastSyncMs)

    val isoFormat = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
      timeZone = TimeZone.getTimeZone("UTC")
    }

    var newestTs = lastSyncMs
    val batchSize = 100
    var index = 0
    while (index < logs.size) {
      val end = minOf(index + batchSize, logs.size)
      val batch = logs.subList(index, end)
      val arr = JSONArray()
      var batchMaxTs = newestTs

      for (entry in batch) {
        val obj = JSONObject()
        obj.put("phone_number", entry.phoneNumber)
        obj.put("call_type", entry.callType)
        obj.put("duration", entry.duration)
        obj.put("timestamp", isoFormat.format(Date(entry.timestampMs)))
        arr.put(obj)
        if (entry.timestampMs > batchMaxTs) {
          batchMaxTs = entry.timestampMs
        }
      }

      val payload = JSONObject().put("call_logs", arr).toString()
      var code = postJson("$apiBaseUrl/call-logs/sync/", payload, accessToken)

      if (code == 401 && !refreshToken.isNullOrEmpty()) {
        val refreshed = refreshAccessToken(apiBaseUrl, refreshToken)
        if (!refreshed.isNullOrEmpty()) {
          accessToken = refreshed
          prefs.edit().putString(KEY_ACCESS_TOKEN, accessToken).apply()
          code = postJson("$apiBaseUrl/call-logs/sync/", payload, accessToken)
        }
      }

      if (code !in 200..299) {
        return Result.retry()
      }

      newestTs = batchMaxTs
      prefs.edit().putLong(KEY_LAST_SYNC_MS, newestTs).apply()
      index = end
    }

    // Upload audio recordings for ALL answered calls in the last 24 hours that haven't been uploaded yet
    // (Option A dialer recording folder -> Option B ActiveCallRecorder cache files)
    val fallbackPath = inputData.getString(KEY_FALLBACK_AUDIO_PATH)
    val lookbackMs = maxOf(0L, System.currentTimeMillis() - 24L * 60 * 60 * 1000L)
    val recentAnswered = readNewCallLogs(lookbackMs).filter { it.duration > 0 }

    val uploadedKeysRaw = prefs.getString("uploaded_rec_keys", "") ?: ""
    val uploadedKeys = uploadedKeysRaw.split(",").filter { it.isNotBlank() }.toMutableList()
    val uploadedSet = uploadedKeys.toMutableSet()

    val uploadedFileIdsRaw = prefs.getString("uploaded_file_ids", "") ?: ""
    val uploadedFileIds = uploadedFileIdsRaw.split(",").filter { it.isNotBlank() }.toMutableList()
    val uploadedFileSet = uploadedFileIds.toMutableSet()

    val recCacheDir = File(appContext.cacheDir, "call_recs")
    val cachedFiles = recCacheDir.listFiles()?.filter { it.isFile && it.length() > 2048 }?.toMutableList()
      ?: mutableListOf()
    if (!fallbackPath.isNullOrEmpty()) {
      val fb = File(fallbackPath)
      if (fb.exists() && fb.length() > 2048 && cachedFiles.none { it.absolutePath == fb.absolutePath }) {
        cachedFiles.add(fb)
      }
    }

    var hasRecentUnmatched = false
    val nowMs = System.currentTimeMillis()

    for (entry in recentAnswered) {
      val recKey = "${entry.timestampMs}_${entry.phoneNumber}"
      if (uploadedSet.contains(recKey)) continue

      val callEndMs = entry.timestampMs + entry.duration * 1000L
      val dialerRec = findMatchingDialerRecording(entry.timestampMs, callEndMs, entry.phoneNumber, uploadedFileSet)
      var uploadedOk = false
      if (dialerRec != null) {
        val fileId = dialerRec.first.toString()
        var uploadResult = uploadRecordingUri(
          apiBaseUrl = apiBaseUrl,
          token = accessToken,
          uri = dialerRec.first,
          fileName = dialerRec.second,
          mimeType = dialerRec.third,
          entry = entry,
          isoFormat = isoFormat
        )
        if (uploadResult == 401 && !refreshToken.isNullOrEmpty()) {
          val refreshed = refreshAccessToken(apiBaseUrl, refreshToken)
          if (!refreshed.isNullOrEmpty()) {
            accessToken = refreshed
            prefs.edit().putString(KEY_ACCESS_TOKEN, accessToken).apply()
            uploadResult = uploadRecordingUri(
              apiBaseUrl = apiBaseUrl,
              token = accessToken,
              uri = dialerRec.first,
              fileName = dialerRec.second,
              mimeType = dialerRec.third,
              entry = entry,
              isoFormat = isoFormat
            )
          }
        }
        uploadedOk = uploadResult in 200..299
        if (uploadedOk) {
          uploadedFileSet.add(fileId)
          uploadedFileIds.add(fileId)
        }
      } else {
        val matchedCache = cachedFiles
          .filter { kotlin.math.abs(it.lastModified() - callEndMs) <= 3 * 60 * 1000L }
          .minByOrNull { kotlin.math.abs(it.lastModified() - callEndMs) }

        if (matchedCache != null && matchedCache.exists()) {
          if (!hasAudibleAudio(matchedCache)) {
            // Do not upload silent Android-blocked mic fallback recordings
            cachedFiles.remove(matchedCache)
            try { matchedCache.delete() } catch (_: Exception) {}
          } else {
            var uploadResult = uploadRecordingUri(
              apiBaseUrl = apiBaseUrl,
              token = accessToken,
              uri = Uri.fromFile(matchedCache),
              fileName = matchedCache.name,
              mimeType = "audio/mp4",
              entry = entry,
              isoFormat = isoFormat
            )
            if (uploadResult == 401 && !refreshToken.isNullOrEmpty()) {
              val refreshed = refreshAccessToken(apiBaseUrl, refreshToken)
              if (!refreshed.isNullOrEmpty()) {
                accessToken = refreshed
                prefs.edit().putString(KEY_ACCESS_TOKEN, accessToken).apply()
                uploadResult = uploadRecordingUri(
                  apiBaseUrl = apiBaseUrl,
                  token = accessToken,
                  uri = Uri.fromFile(matchedCache),
                  fileName = matchedCache.name,
                  mimeType = "audio/mp4",
                  entry = entry,
                  isoFormat = isoFormat
                )
              }
            }
            uploadedOk = uploadResult in 200..299
            if (uploadedOk) {
              cachedFiles.remove(matchedCache)
              try { matchedCache.delete() } catch (_: Exception) {}
            }
          }
        }
      }

      if (uploadedOk) {
        uploadedSet.add(recKey)
        uploadedKeys.add(recKey)
      } else if (nowMs - callEndMs <= 5 * 60 * 1000L) {
        hasRecentUnmatched = true
      }
    }

    if (uploadedKeys.isNotEmpty()) {
      prefs.edit().putString("uploaded_rec_keys", uploadedKeys.takeLast(120).joinToString(",")).apply()
    }
    if (uploadedFileIds.isNotEmpty()) {
      prefs.edit().putString("uploaded_file_ids", uploadedFileIds.takeLast(120).joinToString(",")).apply()
    }

    if (hasRecentUnmatched) {
      enqueueRecordingRetry(appContext, delaySeconds = 45)
    }

    // Prune stale unuploaded cache files older than 3 days
    val cutoffMs = System.currentTimeMillis() - 3L * 24 * 60 * 60 * 1000L
    for (stale in cachedFiles) {
      if (stale.lastModified() < cutoffMs) {
        try { stale.delete() } catch (_: Exception) {}
      }
    }

    return if (waSyncedOk) Result.success() else Result.retry()
  }

  private data class NativeCallEntry(
    val phoneNumber: String,
    val callType: String,
    val duration: Long,
    val timestampMs: Long
  )

  private fun readNewCallLogs(sinceMs: Long): List<NativeCallEntry> {
    val list = mutableListOf<NativeCallEntry>()
    val projection = arrayOf(
      CallLog.Calls.NUMBER,
      CallLog.Calls.TYPE,
      CallLog.Calls.DURATION,
      CallLog.Calls.DATE
    )
    val selection = if (sinceMs > 0L) "${CallLog.Calls.DATE} > ?" else null
    val selectionArgs = if (sinceMs > 0L) arrayOf(sinceMs.toString()) else null
    val sortOrder = "${CallLog.Calls.DATE} ASC"

    try {
      appContext.contentResolver.query(
        CallLog.Calls.CONTENT_URI,
        projection,
        selection,
        selectionArgs,
        sortOrder
      )?.use { cursor ->
        val numCol = cursor.getColumnIndexOrThrow(CallLog.Calls.NUMBER)
        val typeCol = cursor.getColumnIndexOrThrow(CallLog.Calls.TYPE)
        val durCol = cursor.getColumnIndexOrThrow(CallLog.Calls.DURATION)
        val dateCol = cursor.getColumnIndexOrThrow(CallLog.Calls.DATE)

        while (cursor.moveToNext()) {
          val rawNum = cursor.getString(numCol)?.trim()
          val phone = if (rawNum.isNullOrEmpty()) "Unknown" else rawNum.take(20)
          val rawType = cursor.getInt(typeCol)
          val callType = when (rawType) {
            CallLog.Calls.INCOMING_TYPE -> "incoming"
            CallLog.Calls.OUTGOING_TYPE -> "outgoing"
            CallLog.Calls.REJECTED_TYPE -> "rejected"
            else -> "missed"
          }
          val duration = maxOf(0L, cursor.getLong(durCol))
          val timestampMs = cursor.getLong(dateCol)
          list.add(NativeCallEntry(phone, callType, duration, timestampMs))
        }
      }
    } catch (_: Exception) {
    }
    return list
  }

  private fun postJson(urlStr: String, body: String, token: String?): Int =
    postJsonStatic(urlStr, body, token)

  private fun refreshAccessToken(apiBaseUrl: String, refreshToken: String): String? =
    refreshTokenStatic(apiBaseUrl, refreshToken)

  private fun isAudioFile(name: String): Boolean {
    val lower = name.lowercase()
    if (lower.startsWith(".pending") || lower.endsWith(".tmp")) return false
    return lower.endsWith(".m4a") ||
      lower.endsWith(".mp4") ||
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

  private fun collectMatchingFiles(
    dir: File,
    windowStartMs: Long,
    windowEndMs: Long,
    excludedUris: Set<String>,
    depth: Int,
    out: MutableList<File>
  ) {
    if (depth > 3 || !dir.exists() || !dir.isDirectory) return
    val children = dir.listFiles() ?: return
    for (child in children) {
      if (child.isDirectory) {
        if (!child.name.startsWith(".")) {
          collectMatchingFiles(child, windowStartMs, windowEndMs, excludedUris, depth + 1, out)
        }
      } else if (
        child.isFile &&
        !child.name.startsWith(".") &&
        isAudioFile(child.name) &&
        child.length() > 2048 &&
        child.lastModified() in windowStartMs..windowEndMs &&
        !excludedUris.contains(Uri.fromFile(child).toString())
      ) {
        out.add(child)
      }
    }
  }

  private fun hasAudioReadAccess(): Boolean {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && Environment.isExternalStorageManager()) {
      return true
    }
    val audioPerm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      Manifest.permission.READ_MEDIA_AUDIO
    } else {
      Manifest.permission.READ_EXTERNAL_STORAGE
    }
    return ContextCompat.checkSelfPermission(appContext, audioPerm) == PackageManager.PERMISSION_GRANTED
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
      lower.endsWith(".ogg") || lower.endsWith(".opus") -> "audio/ogg"
      lower.endsWith(".3gp") -> "audio/3gpp"
      lower.endsWith(".flac") -> "audio/flac"
      else -> "audio/mp4"
    }
  }

  private fun findMatchingDialerRecording(
    callStartMs: Long,
    callEndMs: Long,
    phoneNumber: String,
    excludedUris: Set<String> = emptySet()
  ): Triple<Uri, String, String>? {
    val windowStartMs = minOf(callStartMs - 2 * 60 * 1000L, callEndMs - 5 * 60 * 1000L)
    val windowEndMs = callEndMs + 5 * 60 * 1000L
    val digits = phoneNumber.filter { it.isDigit() }
    val tailDigits = if (digits.length >= 7) digits.takeLast(7) else ""
    if (!hasAudioReadAccess()) {
      return null
    }

    // 1. Check MediaStore.Audio within [callEndMs - 3m, callEndMs + 3m]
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
      val sinceSec = windowStartMs / 1000L
      val untilSec = windowEndMs / 1000L
      data class RecCandidate(
        val uri: Uri,
        val name: String,
        val mime: String,
        val diffMs: Long,
        val phoneMatched: Boolean
      )
      val candidates = mutableListOf<RecCandidate>()
      appContext.contentResolver.query(
        MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
        projection.toTypedArray(),
        "${MediaStore.Audio.Media.DATE_MODIFIED} >= ? AND ${MediaStore.Audio.Media.DATE_MODIFIED} <= ?",
        arrayOf(sinceSec.toString(), untilSec.toString()),
        "${MediaStore.Audio.Media.DATE_MODIFIED} DESC"
      )?.use { cursor ->
        val idCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media._ID)
        val nameCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DISPLAY_NAME)
        val dataCol = cursor.getColumnIndex(MediaStore.Audio.Media.DATA)
        val modCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DATE_MODIFIED)
        val relCol = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          cursor.getColumnIndex(MediaStore.Audio.Media.RELATIVE_PATH)
        } else -1
        val sizeCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.SIZE)
        val mimeCol = cursor.getColumnIndex(MediaStore.Audio.Media.MIME_TYPE)

        while (cursor.moveToNext()) {
          val name = cursor.getString(nameCol) ?: continue
          val dataPath = if (dataCol >= 0) cursor.getString(dataCol) ?: "" else ""
          val relPath = if (relCol >= 0) cursor.getString(relCol) ?: "" else ""
          val size = cursor.getLong(sizeCol)
          if (size <= 2048) continue
          val combined = "$relPath/$dataPath/$name".lowercase()
          val isExcludedMessenger =
            (combined.contains("whatsapp") ||
              combined.contains("telegram") ||
              combined.contains("/ringtones/") ||
              combined.contains("/notifications/") ||
              combined.contains("/alarms/") ||
              combined.contains("/podcasts/")) && !combined.contains("call")
          if (
            !isExcludedMessenger && (
              combined.contains("call") ||
              combined.contains("record") ||
              combined.contains("callrec") ||
              combined.contains("sound_recorder") ||
              combined.contains("phonerecord") ||
              combined.contains("voice") ||
              combined.contains("acr") ||
              combined.contains("cube")
            )
          ) {
            val uri = ContentUris.withAppendedId(
              MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
              cursor.getLong(idCol)
            )
            if (excludedUris.contains(uri.toString())) continue
            val mime = (if (mimeCol >= 0) cursor.getString(mimeCol) else null) ?: "audio/mp4"
            val modMs = cursor.getLong(modCol) * 1000L
            val phoneMatched = tailDigits.isNotEmpty() && name.filter { it.isDigit() }.contains(tailDigits)
            val bestDiff = minOf(kotlin.math.abs(modMs - callEndMs), kotlin.math.abs(modMs - callStartMs))
            candidates.add(RecCandidate(uri, name, mime, bestDiff, phoneMatched))
          }
        }
      }
      val best = candidates.minWithOrNull(compareBy<RecCandidate> { !it.phoneMatched }.thenBy { it.diffMs })
      if (best != null) {
        return Triple(best.uri, best.name, best.mime)
      }
    } catch (_: Exception) {
    }

    // 2. Fallback direct recursive OEM folder scan within [windowStartMs, windowEndMs]
    val root = Environment.getExternalStorageDirectory()
    val dirs = listOf(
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
    val scannedFiles = mutableListOf<File>()
    for (rel in dirs) {
      val dir = File(root, rel)
      collectMatchingFiles(dir, windowStartMs, windowEndMs, excludedUris, 0, scannedFiles)
    }
    val match = scannedFiles.minWithOrNull(
      compareBy<File> {
        !(tailDigits.isNotEmpty() && it.name.filter { c -> c.isDigit() }.contains(tailDigits))
      }.thenBy { minOf(kotlin.math.abs(it.lastModified() - callEndMs), kotlin.math.abs(it.lastModified() - callStartMs)) }
    )
    if (match != null) {
      return Triple(Uri.fromFile(match), match.name, guessMimeType(match.name))
    }
    return null
  }

  private fun uploadRecordingUri(
    apiBaseUrl: String,
    token: String,
    uri: Uri,
    fileName: String,
    mimeType: String,
    entry: NativeCallEntry,
    isoFormat: SimpleDateFormat
  ): Int {
    val boundary = "----ObluBoundary${System.currentTimeMillis()}"
    var conn: HttpURLConnection? = null
    return try {
      conn = (URL("$apiBaseUrl/call-logs/upload-recording/").openConnection() as HttpURLConnection).apply {
        requestMethod = "POST"
        connectTimeout = 20000
        readTimeout = 30000
        doOutput = true
        setRequestProperty("Authorization", "Bearer $token")
        setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
      }

      DataOutputStream(conn.outputStream).use { out ->
        fun writeField(name: String, value: String) {
          out.writeBytes("--$boundary\r\n")
          out.writeBytes("Content-Disposition: form-data; name=\"$name\"\r\n\r\n")
          out.write(value.toByteArray(Charsets.UTF_8))
          out.writeBytes("\r\n")
        }

        writeField("phone_number", entry.phoneNumber)
        writeField("call_type", entry.callType)
        writeField("duration", entry.duration.toString())
        writeField("timestamp", isoFormat.format(Date(entry.timestampMs)))

        out.writeBytes("--$boundary\r\n")
        out.writeBytes(
          "Content-Disposition: form-data; name=\"file\"; filename=\"$fileName\"\r\n"
        )
        out.writeBytes("Content-Type: $mimeType\r\n\r\n")

        val stream = if (uri.scheme == "file" && uri.path != null) {
          FileInputStream(File(uri.path!!))
        } else {
          appContext.contentResolver.openInputStream(uri)
        }
        stream?.use { input ->
          val buffer = ByteArray(8192)
          var read: Int
          while (input.read(buffer).also { read = it } != -1) {
            out.write(buffer, 0, read)
          }
        }
        out.writeBytes("\r\n--$boundary--\r\n")
        out.flush()
      }

      conn.responseCode
    } catch (_: Exception) {
      -1
    } finally {
      conn?.disconnect()
    }
  }

  /**
   * Decodes PCM samples from a fallback mic recording to verify there is real
   * audible voice energy rather than digital zero/near-zero silence caused by
   * Android call-audio restrictions.
   */
  private fun hasAudibleAudio(file: File): Boolean {
    var extractor: MediaExtractor? = null
    var codec: MediaCodec? = null
    return try {
      extractor = MediaExtractor()
      extractor.setDataSource(file.absolutePath)
      var trackIndex = -1
      var trackFormat: MediaFormat? = null
      for (i in 0 until extractor.trackCount) {
        val fmt = extractor.getTrackFormat(i)
        val mime = fmt.getString(MediaFormat.KEY_MIME) ?: ""
        if (mime.startsWith("audio/")) {
          trackIndex = i
          trackFormat = fmt
          break
        }
      }
      if (trackIndex < 0 || trackFormat == null) return false

      extractor.selectTrack(trackIndex)
      val mime = trackFormat.getString(MediaFormat.KEY_MIME) ?: return false
      val durationUs = if (trackFormat.containsKey(MediaFormat.KEY_DURATION)) {
        trackFormat.getLong(MediaFormat.KEY_DURATION)
      } else {
        0L
      }
      codec = MediaCodec.createDecoderByType(mime)
      codec.configure(trackFormat, null, null, 0)
      codec.start()

      val info = MediaCodec.BufferInfo()
      var peakAbs = 0
      var sumSquares = 0.0
      var sampleCount = 0L

      fun sampleWindow(maxWindowSamples: Long): Boolean {
        var inputDone = false
        var outputDone = false
        var iterations = 0
        var windowSamples = 0L
        while (!outputDone && windowSamples < maxWindowSamples && iterations < 250) {
          iterations++
          if (!inputDone) {
            val inIdx = codec!!.dequeueInputBuffer(5000)
            if (inIdx >= 0) {
              val inBuf = codec!!.getInputBuffer(inIdx)
              val sampleSize = if (inBuf != null) extractor!!.readSampleData(inBuf, 0) else -1
              if (sampleSize < 0) {
                codec!!.queueInputBuffer(inIdx, 0, 0, 0L, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                inputDone = true
              } else {
                codec!!.queueInputBuffer(inIdx, 0, sampleSize, extractor!!.sampleTime, 0)
                extractor!!.advance()
              }
            }
          }

          val outIdx = codec!!.dequeueOutputBuffer(info, 5000)
          if (outIdx >= 0) {
            val outBuf = codec!!.getOutputBuffer(outIdx)
            if (outBuf != null && info.size > 0) {
              outBuf.position(info.offset)
              outBuf.limit(info.offset + info.size)
              val shortBuf = outBuf.order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
              while (shortBuf.hasRemaining() && windowSamples < maxWindowSamples) {
                val s = kotlin.math.abs(shortBuf.get().toInt())
                if (s > peakAbs) peakAbs = s
                sumSquares += s.toDouble() * s.toDouble()
                sampleCount++
                windowSamples++
              }
            }
            codec!!.releaseOutputBuffer(outIdx, false)
            if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) {
              outputDone = true
            }
            if (peakAbs >= 600 && sampleCount >= 4000L) {
              return true
            }
          }
        }
        return false
      }

      // Check initial ~4s window, then seek to midpoint if silent (handles outgoing ring delay)
      if (sampleWindow(16000L * 4L)) return true
      if (durationUs > 8_000_000L) {
        extractor.seekTo(durationUs / 2L, MediaExtractor.SEEK_TO_CLOSEST_SYNC)
        codec.flush()
        if (sampleWindow(16000L * 4L)) return true
      }

      if (sampleCount == 0L) return false
      val rms = kotlin.math.sqrt(sumSquares / sampleCount.toDouble())
      peakAbs >= 350 || rms >= 60.0
    } catch (_: Exception) {
      false
    } finally {
      try { codec?.stop() } catch (_: Exception) {}
      try { codec?.release() } catch (_: Exception) {}
      try { extractor?.release() } catch (_: Exception) {}
    }
  }
}
