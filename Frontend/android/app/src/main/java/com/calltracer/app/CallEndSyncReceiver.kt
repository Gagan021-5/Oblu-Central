package com.calltracer.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.telephony.TelephonyManager
import androidx.core.content.ContextCompat

class CallEndSyncReceiver : BroadcastReceiver() {
  companion object {
    private const val KEY_LAST_PHONE_STATE = "last_phone_state"
  }

  override fun onReceive(context: Context, intent: Intent) {
    val action = intent.action ?: return

    if (action == Intent.ACTION_BOOT_COMPLETED || action == Intent.ACTION_MY_PACKAGE_REPLACED) {
      try {
        CallSyncWorker.ensurePeriodic(context)
        CallSyncWorker.enqueueImmediate(context, delaySeconds = 5)
      } catch (_: Exception) {
      }
      return
    }

    if (action == TelephonyManager.ACTION_PHONE_STATE_CHANGED) {
      val state = intent.getStringExtra(TelephonyManager.EXTRA_STATE) ?: return
      val prefs = context.getSharedPreferences(CallSyncWorker.PREFS_NAME, Context.MODE_PRIVATE)
      val prevState = prefs.getString(KEY_LAST_PHONE_STATE, null)
      val wasInCall = prevState == TelephonyManager.EXTRA_STATE_OFFHOOK ||
        prevState == TelephonyManager.EXTRA_STATE_RINGING
      prefs.edit().putString(KEY_LAST_PHONE_STATE, state).apply()

      if (state == TelephonyManager.EXTRA_STATE_OFFHOOK) {
        try {
          val svcIntent = Intent(context, CallRecorderService::class.java).apply {
            this.action = CallRecorderService.ACTION_START
          }
          ContextCompat.startForegroundService(context, svcIntent)
        } catch (_: Exception) {
          try {
            ActiveCallRecorder.startRecording(context)
          } catch (_: Exception) {
          }
        }
      } else if (state == TelephonyManager.EXTRA_STATE_IDLE && wasInCall) {
        var recordedPath: String? = null
        try {
          val svcIntent = Intent(context, CallRecorderService::class.java).apply {
            this.action = CallRecorderService.ACTION_STOP
          }
          context.startService(svcIntent)
        } catch (_: Exception) {
          recordedPath = try {
            ActiveCallRecorder.stopRecording()
          } catch (_: Exception) {
            null
          }
        }
        try {
          CallSyncWorker.enqueueImmediate(
            context,
            delaySeconds = 8,
            fallbackAudioPath = recordedPath
          )
        } catch (_: Exception) {
        }
      }
    }
  }
}
