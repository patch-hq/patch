package dev.patchhq.app

import android.content.Context
import android.content.Intent
import expo.modules.notifications.notifications.model.Notification
import expo.modules.notifications.notifications.model.NotificationBehaviorRecord
import expo.modules.notifications.notifications.model.NotificationResponse
import expo.modules.notifications.service.NotificationsService
import expo.modules.notifications.service.delegates.ExpoPresentationDelegate

/** Expo's own notification service, telling the Notifications widget what comes and goes. */
class PatchNotificationsService : NotificationsService() {
  override fun getPresentationDelegate(context: Context) = Presentation(context)

  override fun onReceiveNotificationResponse(context: Context, intent: Intent) {
    super.onReceiveNotificationResponse(context, intent)
    val response = getNotificationResponseFromBroadcastIntent(intent)
    val request = response.notification.notificationRequest
    val tapped = response.actionIdentifier == NotificationResponse.DEFAULT_ACTION_IDENTIFIER
    if (tapped && request.content.isAutoDismiss) Notices.gone(context, listOf(request.identifier))
  }

  class Presentation(context: Context) : ExpoPresentationDelegate(context) {
    override suspend fun createNotification(
      notification: Notification,
      notificationBehavior: NotificationBehaviorRecord?,
    ): android.app.Notification {
      val built = super.createNotification(notification, notificationBehavior)
      // Android reports a swipe only to a delete intent; Expo sets one on grouped notifications alone.
      built.deleteIntent = createGroupedNotificationDeletedIntent(context, notification)
      Notices.posted(context, notification.notificationRequest.identifier, built)
      return built
    }

    override fun dismissNotifications(identifiers: Collection<String>) {
      super.dismissNotifications(identifiers)
      Notices.gone(context, identifiers)
    }

    override fun dismissAllNotifications() {
      val showing = Notices.showing(context).map { it.id }
      super.dismissAllNotifications()
      Notices.gone(context, showing)
    }

    /** Where a swipe arrives. */
    override fun removeOrphanedGroupSummaries(dismissed: Notification) {
      super.removeOrphanedGroupSummaries(dismissed)
      Notices.gone(context, listOf(dismissed.notificationRequest.identifier))
    }
  }
}
