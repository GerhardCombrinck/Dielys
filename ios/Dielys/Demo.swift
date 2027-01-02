// Made-up lists for looking at the screens: no account, no server, nothing
// kept. Debug builds only. Started with `-demo <screen>`, where the screen is
// `signin`, `lists`, `list`, `archived`, `settings` or `help`.
// `scripts/ios-cloud.sh` uses it to take a picture of each. `news` rehearses a
// push: leave the app, and somebody else has added an item to Groceries.
#if DEBUG
    import DielysCore
    import Foundation
    import UIKit

    enum Demo {
        static let screen = UserDefaults.standard.string(forKey: "demo")
        /// `-dark YES`: for a simulator whose own switch does nothing (Run Cloud's).
        static let isDark = UserDefaults.standard.bool(forKey: "dark")
        /// For the App Store pictures (docs/appstore): no title that is only long.
        static let isForStore = UserDefaults.standard.bool(forKey: "store")
        static let deviceId = "demo-phone"
        private static let me = "demo-me"
        private static let then = "2027-01-01T08:00:00.000Z"

        static var isOn: Bool { screen != nil }

        /// What a wake push carries (protocol `WakePush`).
        static let push = ["type": "sync", "listId": "groceries", "seq": "2"]

        static var path: [Route] {
            switch screen {
            case "list": [.list("groceries")]
            case "archived": [.list("camping")]
            case "settings": [.settings]
            case "help": [.help]
            default: []
            }
        }

        static let data = ReplicaData(
            lists: [
                list("groceries", "Groceries", at: "a0", people: 2, notify: [.added]),
                list("hardware", "Hardware shop", at: "a1"),
                list(
                    "long",
                    isForStore
                        ? "Weekend away"
                        : "Everything that has to be fixed before the family comes to stay",
                    at: "a2", role: .member, people: 3),
                list("empty", "Books to read", at: "a3"),
                list("camping", "Camping", at: "a4", archived: true),
            ],
            tasks: items(
                "groceries", ["Coffee", "Milk", "Bread", "Eggs", "Butternut", "Rooibos tea"],
                starred: 1)
                + items("groceries", ["Apples", "Cheese"], done: true)
                + items("hardware", ["Screws, 40 mm", "Masking tape"])
                + items(
                    "long",
                    ["Ask the plumber about the geyser, the kitchen tap and the outside drain"])
                + items("camping", ["Tent", "Gas bottle"])
                + items("camping", ["Torch"], done: true),
            cursors: ["groceries", "hardware", "long", "empty", "camping"].map {
                ListCursor(listId: $0, cursor: 1)
            },
            outbox: [],
            activity: []
        )

        private static func list(
            _ id: String, _ title: String, at position: String, role: MembershipRole = .owner,
            people: Int = 1, notify: [NotifyEvent] = [], archived: Bool = false
        ) -> LocalList {
            LocalList(
                id: id,
                list: TaskList(
                    id: id, title: title, backgroundPhotoUrl: nil, archived: archived,
                    deletedAt: nil, updatedAt: then),
                role: role, position: position, memberCount: people, notify: notify, rank: 0)
        }

        private static func items(
            _ listId: String, _ titles: [String], starred: Int = 0, done: Bool = false
        ) -> [TaskItem] {
            titles.enumerated().map { index, title in
                TaskItem(
                    id: "\(listId)-\(done ? "done" : "open")-\(index)", listId: listId, title: title,
                    done: done, starred: index < starred, position: "\(done ? "b0" : "a")\(index)",
                    deletedAt: nil, updatedAt: then)
            }
        }

        /// The server's side of `news`: every list as it was, and Groceries one
        /// change further.
        private static func memberships() throws -> Data {
            try JSONEncoder().encode(
                MembershipsResponse(
                    memberships: data.lists.map {
                        Membership(
                            listId: $0.id, role: $0.role ?? .owner, position: $0.position,
                            memberCount: $0.memberCount, maxSeq: $0.id == "groceries" ? 2 : 1,
                            notify: $0.notify)
                    }))
        }

        private static func changes() throws -> Data {
            let item = TaskItem(
                id: "groceries-news", listId: "groceries", title: "Dog food", done: false,
                starred: false, position: "Zz", deletedAt: nil, updatedAt: then)
            return try JSONEncoder().encode(
                CatchUpResponse(
                    listId: "groceries", since: 1,
                    changes: [
                        ChangeEnvelope(
                            seq: 2, listId: "groceries", idempotencyKey: "demo-news",
                            deviceId: "demo-other-phone", serverTimestamp: then,
                            authorUserId: "demo-other", entity: .task(item))
                    ], maxSeq: 2, truncated: false))
        }

        struct Session: TokenStore {
            func load() -> AuthTokens? {
                screen == "signin"
                    ? nil
                    : AuthTokens(
                        accessToken: "demo", refreshToken: "demo", deviceId: deviceId, userId: me)
            }

            func save(_ tokens: AuthTokens?) {}
        }

        /// Answers what a sheet asks for, and is out of reach for the rest.
        struct Server: HTTPTransport {
            func send(_ request: HTTPRequest) async throws -> HTTPResponse {
                let answer: String
                if screen == "news", await UIApplication.shared.applicationState == .background {
                    if request.path == "/auth/memberships" {
                        return HTTPResponse(status: 200, body: try memberships())
                    } else if request.path.hasPrefix("/lists/groceries/changes") {
                        return HTTPResponse(status: 200, body: try changes())
                    }
                }
                if request.path.hasSuffix("/members") {
                    answer = """
                        {"members":[
                          {"userId":"\(me)","email":"me@dielys.test","role":"owner"},
                          {"userId":"demo-other","email":"someone@dielys.test","role":"member"}
                        ]}
                        """
                } else if request.path == "/auth/magic/request" {
                    answer = #"{"expiresIn":900,"requestId":"demo"}"#
                } else if request.path == "/auth/memberships/notify" {
                    answer = "{}"
                } else if request.path == "/auth/password" {
                    answer = #"{"hasPassword":false}"#
                } else {
                    throw URLError(.notConnectedToInternet)
                }
                return HTTPResponse(status: 200, body: Data(answer.utf8))
            }
        }
    }
#endif
