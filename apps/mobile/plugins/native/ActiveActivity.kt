package dev.patchhq.app

import android.app.Activity
import android.app.Application
import android.os.Bundle
import androidx.fragment.app.FragmentActivity
import java.lang.ref.WeakReference

/**
 * The activity Patch has on screen, from Application start. React Native's own `currentActivity`
 * is empty on a context made while an activity is already resumed (a reload after a failed load,
 * an update's reload), so the check's prompt cannot rely on it.
 */
object ActiveActivity {
  @Volatile private var resumed: WeakReference<FragmentActivity>? = null

  fun install(app: Application) {
    app.registerActivityLifecycleCallbacks(
      object : Application.ActivityLifecycleCallbacks {
        override fun onActivityResumed(activity: Activity) {
          if (activity is FragmentActivity) resumed = WeakReference(activity)
        }

        override fun onActivityPaused(activity: Activity) = leave(activity)

        override fun onActivityDestroyed(activity: Activity) = leave(activity)

        override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}

        override fun onActivityStarted(activity: Activity) {}

        override fun onActivityStopped(activity: Activity) {}

        override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
      },
    )
  }

  private fun leave(activity: Activity) {
    if (resumed?.get() === activity) resumed = null
  }

  /** The resumed activity that can show the prompt, or null when none is on screen. */
  fun current(): FragmentActivity? = resumed?.get()
}
