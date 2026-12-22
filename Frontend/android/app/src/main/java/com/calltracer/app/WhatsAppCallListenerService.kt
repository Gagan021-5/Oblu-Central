package com.calltracer.app

import android.app.Notification
import android.app.Person
import android.content.Context
import android.os.Build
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
import java.util.concurrent.Executors

/**
 * NotificationListenerService that captures WhatsApp & WhatsApp Business
 * call lifecycle notifications (no audio recording — metadata/logs only).
 */
class WhatsAppCallListenerService : NotificationListenerService() {

    companion object {
        private const val TAG = "WhatsAppCallListener"
        const val KEY_WA_QUEUE = "whatsapp_call_queue"
        const val KEY_WA_LAST_EVENT = "whatsapp_last_event"
        private const val MAX_QUEUE_SIZE = 200
        private const val DEDUP_WINDOW_MS = 10_000L

        private val SUPPORTED_PACKAGES = setOf(
            "com.whatsapp.w4b",
            "com.whatsapp"
        )

        private val queueLock = Any()
        private val immediateFlushExecutor = Executors.newSingleThreadExecutor()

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
        recordDiagnostic("listener_connected")
        triggerBackgroundAndImmediateFlush()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        if (sbn.packageName !in SUPPORTED_PACKAGES) return
        val notification = sbn.notification ?: return
        val extras = notification.extras ?: return

        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
        val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim().orEmpty()
        val bigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()?.trim().orEmpty()
        val subText = extras.getCharSequence(Notification.EXTRA_SUB_TEXT)?.toString()?.trim().orEmpty()
        val infoText = extras.getCharSequence(Notification.EXTRA_INFO_TEXT)?.toString()?.trim().orEmpty()
        val convTitle = extras.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE)?.toString()?.trim().orEmpty()
        val textLines = extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)
            ?.mapNotNull { it?.toString()?.trim() }
            ?.filter { it.isNotEmpty() }
            ?: emptyList()

        val callPersonName = extractCallPersonName(extras)
        val bodyLower = (listOf(text, bigText, subText, infoText) + textLines)
            .filter { it.isNotEmpty() }
            .joinToString(" ")
            .lowercase(Locale.US)
        val titleLower = title.lowercase(Locale.US)
        val combinedLower = "$titleLower $bodyLower"
        val isGroupSummary = (notification.flags and Notification.FLAG_GROUP_SUMMARY) != 0

        // Detect missed call notifications (ignore multi-item group summary unless it has explicit single caller)
        if (isMissedNotification(combinedLower)) {
            if (isGroupSummary && textLines.size > 1) {
                for (line in textLines) {
                    val lineCaller = cleanMissedLine(line)
                    if (lineCaller.isNotEmpty() && !isGenericStatusTitle(lineCaller)) {
                        clearMatchingActiveCall(sbn.packageName, lineCaller)
                        enqueueCallLog(
                            callerRaw = lineCaller,
                            callType = "missed",
                            durationSec = 0,
                            timestampMs = if (sbn.postTime > 0) sbn.postTime else System.currentTimeMillis(),
                            packageName = sbn.packageName
                        )
                    }
                }
                return
            }

            if (isGroupSummary) return

            val caller = extractMissedCaller(title, text, bigText, convTitle, callPersonName, textLines)
            if (caller.isNotEmpty() && !isGenericStatusTitle(caller)) {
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

        if (isGroupSummary) return

        val existing = activeCalls[sbn.key]
        val detectedPhase = detectActiveCallPhase(notification, extras, bodyLower, existing?.phase) ?: return

        val caller = listOf(
            cleanCallerString(title),
            cleanCallerString(callPersonName),
            cleanCallerString(convTitle),
            cleanCallerString(subText)
        ).firstOrNull { it.isNotEmpty() && !isGenericStatusTitle(it) } ?: return

        val now = System.currentTimeMillis()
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
            recordDiagnostic("active:${sbn.packageName}:$detectedPhase")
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
                        recordDiagnostic("ongoing:${sbn.packageName}:${existing.direction}")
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

    private fun extractCallPersonName(extras: android.os.Bundle): String {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            try {
                @Suppress("DEPRECATION")
                val person = extras.getParcelable<Person>("android.callPerson")
                val name = person?.name?.toString()?.trim().orEmpty()
                if (name.isNotEmpty()) return name
            } catch (_: Exception) {
            }
        }
        return ""
    }

    private fun detectActiveCallPhase(
        notification: Notification,
        extras: android.os.Bundle,
        bodyLower: String,
        existingPhase: CallPhase?
    ): CallPhase? {
        // Ignore non-call WhatsApp notifications (backups, sync banners, etc.)
        if (bodyLower.contains("backup") ||
            bodyLower.contains("backing up") ||
            bodyLower.contains("checking for new messages") ||
            bodyLower.contains("whatsapp web") ||
            bodyLower.contains("linked device") ||
            bodyLower.contains("chat history")
        ) {
            return null
        }

        val isCallCategory = notification.category == Notification.CATEGORY_CALL
        val isOngoingFlag = (notification.flags and Notification.FLAG_ONGOING_EVENT) != 0
        val hasChronometer = extras.getBoolean(Notification.EXTRA_SHOW_CHRONOMETER, false)
        val androidCallType = extras.getInt("android.callType", 0) // 1=incoming, 2=ongoing, 3=screening
        val actionTitles = notification.actions
            ?.mapNotNull { it.title?.toString()?.lowercase(Locale.US)?.trim() }
            ?: emptyList()

        val hasAnswerAction = actionTitles.any { it.contains("answer") || it.contains("accept") }
        val hasDeclineAction = actionTitles.any { it.contains("decline") || it.contains("reject") }
        val hasHangupAction = actionTitles.any {
            it.contains("hang up") || it.contains("end call") || it == "end" || it.contains("leave")
        }

        val looksLikeCallNotification = isCallCategory ||
            androidCallType in 1..3 ||
            (isOngoingFlag && (
                hasChronometer ||
                    hasHangupAction ||
                    (hasAnswerAction && hasDeclineAction) ||
                    bodyLower.contains("voice call") ||
                    bodyLower.contains("video call") ||
                    bodyLower.contains("calling") ||
                    bodyLower.contains("ringing") ||
                    bodyLower.contains("connecting")
                ))

        if (!looksLikeCallNotification) return null

        // 1. Explicit outgoing dialing signals MUST take precedence over CallStyle ongoing=2
        if (bodyLower.contains("calling") ||
            bodyLower.contains("ringing") ||
            bodyLower.contains("dialing") ||
            bodyLower.contains("connecting") ||
            bodyLower.contains("waiting") ||
            bodyLower.contains("outgoing voice call") ||
            bodyLower.contains("outgoing video call")
        ) {
            return CallPhase.OUTGOING
        }

        // 2. Active ongoing call (text cues OR CallStyle chronometer ticking timer)
        if (bodyLower.contains("ongoing voice call") ||
            bodyLower.contains("ongoing video call") ||
            bodyLower.contains("ongoing call") ||
            bodyLower.contains("call in progress") ||
            bodyLower.contains("tap to return to call") ||
            bodyLower.contains("on hold") ||
            hasChronometer ||
            Regex("""\b\d{1,2}:\d{2}\b""").containsMatchIn(bodyLower)
        ) {
            return CallPhase.ONGOING
        }

        // 3. Incoming call (CallStyle type=1, Answer+Decline actions, or text cues)
        if (androidCallType == 1 ||
            (hasAnswerAction && hasDeclineAction) ||
            bodyLower.contains("incoming voice call") ||
            bodyLower.contains("incoming video call") ||
            bodyLower.contains("incoming call") ||
            bodyLower.contains("is calling")
        ) {
            return CallPhase.INCOMING
        }

        // 4. Generic CallStyle fallback (preserve prior phase so dialing stays outgoing until timer starts)
        if (existingPhase != null) return existingPhase
        return if (hasHangupAction || androidCallType == 2) CallPhase.OUTGOING else CallPhase.INCOMING
    }

    private fun isMissedNotification(combinedLower: String): Boolean {
        return combinedLower.contains("missed voice call") ||
            combinedLower.contains("missed video call") ||
            combinedLower.contains("missed call")
    }

    private fun cleanMissedLine(line: String): String {
        return line
            .replace(Regex("""\bmissed\s+(voice|video)?\s*calls?\b""", RegexOption.IGNORE_CASE), "")
            .replace(Regex("""^\d+\s+"""), "")
            .replace(Regex("""[:\-•]+$"""), "")
            .replace(Regex("""^[:\-•]+"""), "")
            .trim()
    }

    private fun extractMissedCaller(
        title: String,
        text: String,
        bigText: String,
        convTitle: String,
        callPersonName: String,
        textLines: List<String>
    ): String {
        if (callPersonName.isNotEmpty() && !callPersonName.lowercase(Locale.US).contains("missed")) {
            return cleanCallerString(callPersonName)
        }
        val titleLower = title.lowercase(Locale.US)
        if (titleLower.contains("missed")) {
            val candidates = listOf(bigText, text, convTitle) + textLines
            for (cand in candidates) {
                val cleaned = cleanCallerString(cand)
                if (cleaned.isNotEmpty() && !cleaned.lowercase(Locale.US).contains("missed")) {
                    return cleaned
                }
                val stripped = cleanMissedLine(cleaned)
                if (stripped.isNotEmpty() && !isGenericStatusTitle(stripped)) {
                    return stripped
                }
            }
            return ""
        }
        val cleanedTitle = cleanCallerString(title)
        if (cleanedTitle.isNotEmpty() && !isGenericStatusTitle(cleanedTitle)) {
            return cleanedTitle
        }
        return cleanCallerString(convTitle)
    }

    private fun cleanCallerString(raw: String): String {
        return raw
            .replace(Regex("""^(WhatsApp\s*(Business)?\s*[-:]\s*)""", RegexOption.IGNORE_CASE), "")
            .trim()
    }

    private fun isGenericStatusTitle(title: String): Boolean {
        val lower = title.lowercase(Locale.US).trim()
        return lower.isEmpty() ||
            lower == "whatsapp" ||
            lower == "whatsapp business" ||
            lower == "voice call" ||
            lower == "video call" ||
            lower.startsWith("checking for") ||
            lower.startsWith("finished backup") ||
            lower.contains("missed call") ||
            lower.contains("missed voice call") ||
            lower.contains("missed video call")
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

    private fun recordDiagnostic(info: String) {
        try {
            val prefs = applicationContext.getSharedPreferences(CallSyncWorker.PREFS_NAME, Context.MODE_PRIVATE)
            prefs.edit().putString(KEY_WA_LAST_EVENT, "${System.currentTimeMillis()}|$info").apply()
        } catch (_: Exception) {
        }
    }

    private fun triggerBackgroundAndImmediateFlush() {
        CallSyncWorker.enqueueWhatsAppSync(applicationContext)
        immediateFlushExecutor.execute {
            try {
                CallSyncWorker.flushWhatsAppQueueNow(applicationContext)
            } catch (_: Exception) {
            }
        }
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

        recordDiagnostic("queued:${callType}:${durationSec}s:${phoneValue.take(20)}")
        Log.d(TAG, "Queued WhatsApp call: type=$callType, dur=${durationSec}s, caller=$phoneValue")
        triggerBackgroundAndImmediateFlush()
    }
}
