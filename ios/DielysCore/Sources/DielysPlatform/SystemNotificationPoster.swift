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
        /// The app's own switch: off shows nothing, whatever the system allows.
        private let isSwitchedOn: @MainActor () -> Bool

        public init(
            center: UNUserNotificationCenter = .current(),
            isSwitchedOn: @escaping @MainActor () -> Bool
        ) {
            self.center = center
            self.isSwitchedOn = isSwitchedOn
        }

        public enum Permission: Sendable {
            case allowed
            /// Said no, or turned off since. Only the phone's settings undo it.
            case refused
            case notAsked
        }

        public func permission() async -> Permission {
            switch await center.notificationSettings().authorizationStatus {
            case .authorized, .provisional, .ephemeral: .allowed
            case .notDetermined: .notAsked
            default: .refused
            }
        }

        public func isAllowed() async -> Bool {
            guard isSwitchedOn() else { return false }
            return await permission() == .allowed
        }

        /// Asks the person, the first time; after that it only answers. Never
        /// before a list's notifications are on, here or on another phone: a
        /// question with no reason attached is one people answer "no" to.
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
