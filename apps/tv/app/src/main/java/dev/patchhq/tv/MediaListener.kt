package dev.patchhq.tv

import android.service.notification.NotificationListenerService

/**
 * Holds no logic. Being an enabled notification listener is what lets the app
 * read and control the media sessions of other apps (MediaSessionManager).
 */
class MediaListener : NotificationListenerService()
