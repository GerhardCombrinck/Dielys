// The phone's notification centre behind `NotificationPoster`. What a
// notification says is decided in `ListNotifier`; this shows it.
//
// Apple platforms only. On Linux, where the tests run, this file is empty.
#if canImport(UserNotifications)
    import DielysRuntime
    import Foundation
    @preconcurrency import UserNotifications

    @MainActor
    public final class SystemNotificationPoster: NotificationPoster {
        /// Where a notification carries the list it is about, for the tap that opens it.
        public nonisolated static let listIdKey = "listId"

        private let center: UNUserNotificationCenter

        public init(center: UNUserNotificationCenter = .current()) {
            self.center = center
        }

        public func isAllowed() async -> Bool {
            let status = await center.notificationSettings().authorizationStatus
            return status == .authorized || status == .provisional
        }

        /// Asks the person, the first time. Called when somebody first turns a
        /// list's notifications on, not when the app starts: a question with
        /// no reason attached is one people answer "no" to.
        public func requestPermission() async -> Bool {
            (try? await center.requestAuthorization(options: [.alert, .sound])) ?? false
        }

        public func post(_ notification: ListNotification) async {
            let content = UNMutableNotificationContent()
            content.title = notification.title
            content.body = notification.body
            content.sound = .default
            // One notification per list: the same identifier replaces the one
            // already on screen, and the thread keeps a list's together.
            content.threadIdentifier = notification.listId
            content.userInfo = [Self.listIdKey: notification.listId]
            let request = UNNotificationRequest(
                identifier: notification.listId, content: content, trigger: nil)
            try? await center.add(request)
        }

        public func cancel(listId: String) {
            center.removeDeliveredNotifications(withIdentifiers: [listId])
            center.removePendingNotificationRequests(withIdentifiers: [listId])
        }
    }
#endif
