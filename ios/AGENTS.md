# ios/AGENTS.md

The iPhone app ([ADR 0022](../docs/adr/0022-native-iphone-app.md)). So far it is one Swift
package, `DielysCore`: the app's logic with no screens. The app itself, its Xcode project and
its signing do not exist yet.

## Running it without a Mac

```sh
scripts/swift.sh test          # or: scripts/verify.sh ios
scripts/swift.sh build
```

`scripts/swift.sh` uses a `swift` on PATH when there is one, and otherwise the official Swift
image in Docker (Linux). Nothing is installed on Windows, and the build output goes to a
Docker volume, not into the working tree. CI runs the same tests in the same image, and again
on a macOS runner, because Foundation on a Mac is Apple's own and on Linux it is the
open-source one.

The image tag is pinned in `scripts/swift.sh` and in `.github/workflows/ci.yml`. Change both
together. `Package.swift` says tools version 6.0, so the package must keep compiling with the
older Swift a macOS runner may have: do not use a language feature newer than 6.0 without
raising it there.

## What is in `DielysCore`

| Folder | What | Follows |
|---|---|---|
| `Wire/` | The wire types and their JSON. | `protocol/src/types.ts`, and the membership and signal types of `auth.ts` and `signal.ts` |
| `Domain/` | Positions, ordering, ids, timestamps. Pure. | `server/src/domain/position.ts`, the web client's `domain/` |
| `Data/` | `Replica` (local copy and outbox), `Repository` (what a person does), `SyncEngine` (drain, then pull). | The web client's `data/replica.ts`, `repository.ts`, `syncEngine.ts` |

It is a port of the web client's logic, file for file, because that is the client whose
shape (one thread, memory as the working copy, storage behind an interface) fits Swift's main
actor. Android's is the same behaviour in a different shape. When the behaviour changes on one
client, change it on all three; the shared scenarios are what notice if you do not.

## Rules

- **`protocol/` comes first**, here as everywhere (F1). A wire type is changed in
  `protocol/src/`, `PROTOCOL.md` and the fixtures before it is changed in `Wire/`.
- **No SwiftUI, no UIKit, no dependency but Foundation** (N1, ADR 0022). `ArchitectureTests`
  fails on any other import. That is what lets the logic be tested on Linux.
- **A task is `TaskItem`.** `Task` is Swift's word for a unit of concurrent work. On the wire
  and in the other clients it is `Task`.
- **A field the contract types as `T | null` is always written**, as an explicit `null` when
  empty. Swift leaves a `nil` out by default, so those types encode by hand. A patch is the
  opposite: `nil` means "leave alone" and is left out (F5.4).
- **Positions and ids are compared with `precedesInCodeUnitOrder`**, never with `<` on
  `String`, which compares by Unicode rules the other clients do not use.
- **`Replica`, `Repository` and `SyncEngine` are on the main actor.** A tap, a screen reading
  and an answer from the server never interleave inside a write. Network calls are `async` and
  suspend; nothing blocks.
- **Timestamps come from `Timestamp.iso8601`**, not a date formatter, so the text is the same
  on every platform and in every locale.

## Tests

- `ScenarioTests` plays every file in `protocol/fixtures/scenarios/` against the real replica,
  repository and engine, with `FakeServer` (in `Support.swift`) as the server. The web client
  and Android play the same files. A runner throws on a step it does not know.
- `WireFixtureTests` decodes every fixture this client reads and encodes it back, compared by
  meaning (F4). A new fixture directory, or a new file under `fixtures/auth/`, fails until it
  is either read or listed there as not read yet.
- `PositionTests` holds `Position` to `protocol/fixtures/positions.json`.
- `LogicTests` covers what the scenarios do not reach: one write per commit, the memberships
  answer, list order, moving between lists, and when the engine asks the server.

The tests find `protocol/fixtures/` from their own file path, so they read the repository's
one copy. They need the whole repository checked out, not the package alone.

## Not here yet

- **Storage.** `Persistence` is an interface and the tests use a dictionary. What the app
  stores the replica in (SQLite, files, or Apple's own store) is not decided.
- **When to sync.** `SyncEngine` has `sync`, `drain`, `catchUp`, `receive` and `signal`, but
  nothing that decides when to call them, coalesces a burst of taps or retries with backoff.
  That depends on the app's life cycle and background tasks.
- **The network.** `SyncAPI` is an interface; there is no HTTP client, no session, no sockets.
- **Sign-in, invites, the member list**, and their wire types.
- **A wake push.** The server only speaks Android's push service.
- **Colours and words.** `design/generate.mjs` does not write Swift files yet (ADR 0022 says
  it will, when there are screens to use them).
