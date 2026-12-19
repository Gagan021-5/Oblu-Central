package com.calltracer.app

import android.app.Notification
import android.content.Context
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.ConcurrentHashMap

/**
 * Isolated NotificationListenerService that captures WhatsApp & WhatsApp Business
 * call lifecycle notifications (no audio recording — metadata/logs only).
 */
class WhatsAppCallListenerService : NotificationListenerService() {

    companion object {
        private const val TAG = "WhatsAppCallListener"
        const val KEY_WA_QUEUE = "whatsapp_call_queue"
        private const val MAX_QUEUE_SIZE = 200
        private const val DEDUP_WINDOW_MS = 10_000L

        private val SUPPORTED_PACKAGES = setOf(
            "com.whatsapp.w4b",
            "com.whatsapp"
        )

        private val queueLock = Any()

        fun popOrPeekQueue(context: Context): JSONArray {
            synchronized(queueLock) {
                val prefs = context.getSharedPreferences(CallSyncWorker.PREFS_NAME, Context.MODE_PRIVATE)
                val raw = prefs.getString(KEY_WA_QUEUE, "[]") ?: "[]"
                return try {
                    JSONArray(raw)
                } catch (_: Exception) {
                    JSONArray()
                }
            }
        }

        fun removeSyncedCount(context: Context, count: Int) {
            synchronized(queueLock) {
                val prefs = context.getSharedPreferences(CallSyncWorker.PREFS_NAME, Context.MODE_PRIVATE)
                val raw = prefs.getString(KEY_WA_QUEUE, "[]") ?: "[]"
                val current = try {
                    JSONArray(raw)
                } catch (_: Exception) {
                    JSONArray()
                }
                if (count >= current.length()) {
                    prefs.edit().putString(KEY_WA_QUEUE, "[]").apply()
                    return
                }
                val remaining = JSONArray()
                for (i in count until current.length()) {
                    remaining.put(current.get(i))
                }
                prefs.edit().putString(KEY_WA_QUEUE, remaining.toString()).apply()
            }
        }
    }

    private enum class CallPhase {
        INCOMING,
        OUTGOING,
        ONGOING
    }

    private data class ActiveCallState(
        val key: String,
        val packageName: String,
        var callerNameOrNumber: String,
        var direction: String, // "incoming" or "outgoing"
        var phase: CallPhase,
        val detectedAtMs: Long,
        var ongoingStartMs: Long = 0L,
        var updatedAtMs: Long = detectedAtMs
    )

    private val activeCalls = ConcurrentHashMap<String, ActiveCallState>()
    private val recentEmissions = ConcurrentHashMap<String, Long>()

    override fun onListenerConnected() {
        super.onListenerConnected()
        Log.d(TAG, "WhatsApp NotificationListenerService connected")
        CallSyncWorker.enqueueWhatsAppSync(applicationContext)
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        if (sbn.packageName !in SUPPORTED_PACKAGES) return
        val notification = sbn.notification ?: return
        if ((notification.flags and Notification.FLAG_GROUP_SUMMARY) != 0) return

        val extras = notification.extras ?: return
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
        val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim().orEmpty()
        val bigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()?.trim().orEmpty()
        val subText = extras.getCharSequence(Notification.EXTRA_SUB_TEXT)?.toString()?.trim().orEmpty()

        val bodyLower = listOf(text, bigText, subText).joinToString(" ").lowercase(Locale.US)
        val titleLower = title.lowercase(Locale.US)
        val combinedLower = "$titleLower $bodyLower"

        // Detect missed call notification immediately
        if (isMissedNotification(combinedLower)) {
            val caller = extractMissedCaller(title, text, bigText)
            if (caller.isNotEmpty()) {
                // Cancel any active incoming tracker for the same caller so removal doesn't double-log
                clearMatchingActiveCall(sbn.packageName, caller)
                enqueueCallLog(
                    callerRaw = caller,
                    callType = "missed",
                    durationSec = 0,
                    timestampMs = if (sbn.postTime > 0) sbn.postTime else System.currentTimeMillis(),
                    packageName = sbn.packageName
                )
            }
            return
        }

        val isCallCategory = notification.category == Notification.CATEGORY_CALL
        val detectedPhase = detectActiveCallPhase(bodyLower, isCallCategory) ?: return

        val caller = cleanCallerString(title)
        if (caller.isEmpty() || isGenericStatusTitle(caller)) return

        val now = System.currentTimeMillis()
        val existing = activeCalls[sbn.key]

        if (existing == null) {
            val direction = if (detectedPhase == CallPhase.OUTGOING) "outgoing" else "incoming"
            val ongoingStart = if (detectedPhase == CallPhase.ONGOING) now else 0L
            activeCalls[sbn.key] = ActiveCallState(
                key = sbn.key,
                packageName = sbn.packageName,
                callerNameOrNumber = caller,
                direction = direction,
                phase = detectedPhase,
                detectedAtMs = now,
                ongoingStartMs = ongoingStart,
                updatedAtMs = now
            )
            Log.d(TAG, "Tracked WA call start: key=${sbn.key}, phase=$detectedPhase, dir=$direction, caller=$caller")
        } else {
            existing.callerNameOrNumber = caller
            existing.updatedAtMs = now
            when (detectedPhase) {
                CallPhase.OUTGOING -> {
                    if (existing.phase != CallPhase.ONGOING) {
                        existing.direction = "outgoing"
                        existing.phase = CallPhase.OUTGOING
                    }
                }
                CallPhase.INCOMING -> {
                    if (existing.phase != CallPhase.ONGOING) {
                        existing.direction = "incoming"
                        existing.phase = CallPhase.INCOMING
                    }
                }
                CallPhase.ONGOING -> {
                    if (existing.phase != CallPhase.ONGOING) {
                        existing.phase = CallPhase.ONGOING
                        if (existing.ongoingStartMs == 0L) {
                            existing.ongoingStartMs = now
                        }
                        Log.d(TAG, "WA call became ongoing: caller=$caller, dir=${existing.direction}")
                    }
                }
            }
        }
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification?) {
        if (sbn == null) return
        if (sbn.packageName !in SUPPORTED_PACKAGES) return

        val tracked = activeCalls.remove(sbn.key) ?: return
        val now = System.currentTimeMillis()

        when (tracked.phase) {
            CallPhase.ONGOING -> {
                val startMs = if (tracked.ongoingStartMs > 0L) tracked.ongoingStartMs else tracked.detectedAtMs
                val durationSec = ((now - startMs) / 1000L).toInt().coerceAtLeast(1)
                enqueueCallLog(
                    callerRaw = tracked.callerNameOrNumber,
                    callType = tracked.direction,
                    durationSec = durationSec,
                    timestampMs = startMs,
                    packageName = tracked.packageName
                )
            }
            CallPhase.OUTGOING -> {
                enqueueCallLog(
                    callerRaw = tracked.callerNameOrNumber,
                    callType = "outgoing",
                    durationSec = 0,
                    timestampMs = tracked.detectedAtMs,
                    packageName = tracked.packageName
                )
            }
            CallPhase.INCOMING -> {
                // Only log missed if no explicit missed-call notification was emitted for this caller
                enqueueCallLog(
                    callerRaw = tracked.callerNameOrNumber,
                    callType = "missed",
                    durationSec = 0,
                    timestampMs = tracked.detectedAtMs,
                    packageName = tracked.packageName
                )
            }
        }
    }

    private fun detectActiveCallPhase(bodyLower: String, isCallCategory: Boolean): CallPhase? {
        if (bodyLower.isEmpty() && !isCallCategory) return null

        // Ignore non-call WhatsApp notifications
        if (bodyLower.contains("backup") ||
            bodyLower.contains("checking for new messages") ||
            bodyLower.contains("whatsapp web") ||
            bodyLower.contains("linked device")
        ) {
            return null
        }

        // Ongoing indicators (including WhatsApp timer like "00:12" or "ongoing voice call")
        if (bodyLower.contains("ongoing voice call") ||
            bodyLower.contains("ongoing video call") ||
            bodyLower.contains("ongoing call") ||
            bodyLower.contains("call in progress") ||
            bodyLower.contains("tap to return to call") ||
            (isCallCategory && Regex("""\b\d{1,2}:\d{2}\b""").containsMatchIn(bodyLower))
        ) {
            return CallPhase.ONGOING
        }

        // Outgoing indicators
        if (bodyLower.contains("calling") ||
            bodyLower.contains("ringing") ||
            bodyLower.contains("outgoing voice call") ||
            bodyLower.contains("outgoing video call") ||
            bodyLower.contains("dialing")
        ) {
            return CallPhase.OUTGOING
        }

        // Incoming indicators
        if (bodyLower.contains("incoming voice call") ||
            bodyLower.contains("incoming video call") ||
            bodyLower.contains("incoming call") ||
            (isCallCategory && bodyLower.contains("answer") && bodyLower.contains("decline"))
        ) {
            return CallPhase.INCOMING
        }

        return null
    }

    private fun isMissedNotification(combinedLower: String): Boolean {
        return combinedLower.contains("missed voice call") ||
            combinedLower.contains("missed video call") ||
            combinedLower.contains("missed call")
    }

    private fun extractMissedCaller(title: String, text: String, bigText: String): String {
        val titleLower = title.lowercase(Locale.US)
        if (titleLower.contains("missed")) {
            val candidate = if (bigText.isNotEmpty()) bigText else text
            val cleaned = cleanCallerString(candidate)
            if (cleaned.isNotEmpty() && !cleaned.lowercase(Locale.US).contains("missed")) {
                return cleaned
            }
            return ""
        }
        return cleanCallerString(title)
    }

    private fun cleanCallerString(raw: String): String {
        return raw
            .replace(Regex("""^(WhatsApp\s*(Business)?\s*[-:]\s*)""", RegexOption.IGNORE_CASE), "")
            .trim()
    }

    private fun isGenericStatusTitle(title: String): Boolean {
        val lower = title.lowercase(Locale.US)
        return lower == "whatsapp" ||
            lower == "whatsapp business" ||
            lower.startsWith("checking for") ||
            lower.startsWith("finished backup")
    }

    private fun clearMatchingActiveCall(packageName: String, caller: String) {
        val norm = caller.lowercase(Locale.US)
        val iterator = activeCalls.entries.iterator()
        while (iterator.hasNext()) {
            val entry = iterator.next()
            if (entry.value.packageName == packageName &&
                entry.value.callerNameOrNumber.lowercase(Locale.US) == norm
            ) {
                iterator.remove()
            }
        }
    }

    private fun looksLikePhoneNumber(value: String): Boolean {
        val trimmed = value.trim()
        val digits = trimmed.count { it.isDigit() }
        if (digits < 7) return false
        val allowed = trimmed.count { it.isDigit() || it in setOf('+', '-', ' ', '(', ')') }
        return allowed == trimmed.length
    }

    private fun enqueueCallLog(
        callerRaw: String,
        callType: String,
        durationSec: Int,
        timestampMs: Long,
        packageName: String
    ) {
        val now = System.currentTimeMillis()
        val dedupKey = "${packageName}|${callerRaw.lowercase(Locale.US)}|${callType}"
        val lastAt = recentEmissions[dedupKey]
        if (lastAt != null && (now - lastAt) < DEDUP_WINDOW_MS) {
            Log.d(TAG, "Skipped duplicate WA call emission: $dedupKey")
            return
        }
        recentEmissions[dedupKey] = now

        val isNumber = looksLikePhoneNumber(callerRaw)
        val phoneValue = callerRaw.take(100)
        val contactLabel = if (isNumber) "" else callerRaw.take(150)

        val isoFormat = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
            timeZone = TimeZone.getTimeZone("UTC")
        }
        val isoTimestamp = isoFormat.format(Date(timestampMs))

        val item = JSONObject().apply {
            put("phone_number", phoneValue)
            put("call_type", callType)
            put("duration", durationSec)
            put("timestamp", isoTimestamp)
            put("source", "whatsapp_business")
            put("contact_label", contactLabel)
        }

        synchronized(queueLock) {
            val prefs = applicationContext.getSharedPreferences(CallSyncWorker.PREFS_NAME, Context.MODE_PRIVATE)
            val raw = prefs.getString(KEY_WA_QUEUE, "[]") ?: "[]"
            val queue = try {
                JSONArray(raw)
            } catch (_: Exception) {
                JSONArray()
            }
            queue.put(item)
            // Cap queue length if offline for a very long time
            val capped = if (queue.length() > MAX_QUEUE_SIZE) {
                val trimmed = JSONArray()
                for (i in (queue.length() - MAX_QUEUE_SIZE) until queue.length()) {
                    trimmed.put(queue.get(i))
                }
                trimmed
            } else {
                queue
            }
            prefs.edit().putString(KEY_WA_QUEUE, capped.toString()).apply()
        }

        Log.d(TAG, "Queued WhatsApp call: type=$callType, dur=${durationSec}s, caller=$phoneValue")
        CallSyncWorker.enqueueWhatsAppSync(applicationContext)
    }
}
