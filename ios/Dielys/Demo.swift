// Made-up lists for looking at the screens: no account, no server, nothing
// kept. Debug builds only. Started with `-demo <screen>`, where the screen is
// `signin`, `lists`, `list`, `archived`, `settings` or `help`. The simulator
// workflow uses it to take a picture of each.
#if DEBUG
    import DielysCore
    import Foundation

    enum Demo {
        static let screen = UserDefaults.standard.string(forKey: "demo")
        static let deviceId = "demo-phone"
        private static let me = "demo-me"
        private static let then = "2027-01-01T08:00:00.000Z"

        static var isOn: Bool { screen != nil }

        static var path: [Route] {
            switch screen {
            case "list": [.list("groceries")]
            case "archived": [.list("camping")]
            case "settings": [.settings]
            case "help": [.help]
            default: []
            }
        }

        /// Leaves a file named `ready` once the first screen has been drawn: what
        /// the workflow waits for before it takes the picture.
        @MainActor static func screenIsUp() {
            guard isOn else { return }
            Task {
                try? await Task.sleep(for: .milliseconds(500))
                let file = FileManager.default.temporaryDirectory.appendingPathComponent("ready")
                try? Data().write(to: file)
            }
        }

        static let data = ReplicaData(
            lists: [
                list("groceries", "Groceries", at: "a0", people: 2, notify: [.added]),
                list("hardware", "Hardware shop", at: "a1"),
                list(
                    "long", "Everything that has to be fixed before the family comes to stay",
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
                    done: done, starred: index < starred, position: "\(done ? "b" : "a")\(index)",
                    deletedAt: nil, updatedAt: then)
            }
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
                if request.path.hasSuffix("/members") {
                    answer = """
                        {"members":[
                          {"userId":"\(me)","email":"me@dielys.test","role":"owner"},
                          {"userId":"demo-other","email":"someone@dielys.test","role":"member"}
                        ]}
                        """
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
