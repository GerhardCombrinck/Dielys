# CLAUDE.md

See [AGENTS.md](AGENTS.md) first: the repo's shape, and the rules most often gotten wrong.

Index of folder-level notes — read the one for the folder you are about to change:
- [server/migrations/AGENTS.md](server/migrations/AGENTS.md) — Durable Object SQLite
  migrations: one numbered, forward-only series per DO class.
- [protocol/AGENTS.md](protocol/AGENTS.md) — the wire contract: types, `PROTOCOL.md` and
  fixtures come before any server or client code.
- [android/AGENTS.md](android/AGENTS.md) — building the Android app, its locked toolchain
  versions, R8 and releases.
- [android/app/src/main/java/za/co/dielys/data/sync/AGENTS.md](android/app/src/main/java/za/co/dielys/data/sync/AGENTS.md)
  — the outbox, cursor and socket rules every offline scenario depends on.
- [scripts/AGENTS.md](scripts/AGENTS.md) — `verify.sh`, `smoke.sh`, `push-probe.sh` and
  `create-user.ts`: what each proves, what it needs and what it writes.
- [design/AGENTS.md](design/AGENTS.md) — the one source for colours and words, and the
  generator that writes each client's files from it. Never edit a generated file.
- [ios/AGENTS.md](ios/AGENTS.md) — the iPhone app: its Swift package and how to run it without
  a Mac, how the app is put together around it, the rules that keep it testable off a phone,
  and what is written but not yet proven on one.
- [web/AGENTS.md](web/AGENTS.md) — the web client: local replica and outbox, the account
  signal socket, sign-in by email or password, and how it is deployed.

`server/` has no notes file of its own; its rules are in [AGENTS.md](AGENTS.md) and
[docs/CODE_STANDARD.md](docs/CODE_STANDARD.md), and its decisions in [docs/adr/](docs/adr/).
