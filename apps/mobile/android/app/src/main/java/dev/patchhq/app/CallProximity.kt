package dev.patchhq.app

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.PowerManager

/**
 * Whether the phone is held to the ear, from its proximity sensor, for the life of a call.
 * [onNear] hears the state when the sensor first reports and at every change. While the call is
 * on the phone's own outputs ([screenOffWhenNear]) the system's proximity wake lock is held, so
 * Android blanks the screen at the ear and wakes it when the phone comes away. A phone with no
 * proximity sensor never reports, and the call stays where it started.
 */
class CallProximity(context: Context, private val onNear: (Boolean) -> Unit) : SensorEventListener {
  private val sensors = context.getSystemService(Context.SENSOR_SERVICE) as SensorManager
  private val sensor = sensors.getDefaultSensor(Sensor.TYPE_PROXIMITY)
  private val screenLock =
    (context.getSystemService(Context.POWER_SERVICE) as PowerManager).run {
      if (isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK))
        newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "patch:call-proximity")
          .apply { setReferenceCounted(false) }
      else null
    }
  private var near: Boolean? = null

  fun start() {
    sensor?.let { sensors.registerListener(this, it, SensorManager.SENSOR_DELAY_NORMAL) }
  }

  fun screenOffWhenNear(on: Boolean) {
    val lock = screenLock ?: return
    if (on && !lock.isHeld) lock.acquire() else if (!on && lock.isHeld) lock.release()
  }

  fun stop() {
    sensors.unregisterListener(this)
    screenOffWhenNear(false)
  }

  override fun onSensorChanged(event: SensorEvent) {
    val now = event.values[0] < (sensor?.maximumRange ?: return)
    if (now == near) return
    near = now
    onNear(now)
  }

  override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit
}
