# design/

What every client must show alike: the colours and the words
([ADR 0022](../docs/adr/0022-native-iphone-app.md)). Two source files, one generator, and
twelve generated files in the clients.

| File | What it is |
|---|---|
| `tokens.json` | The palette, what each colour is for in the light and dark schemes, the eight list colours, shared corner sizes. |
| `words.json` | Every string a client shows, in English and Afrikaans. |
| `generate.mjs` | Writes the clients' files from those two. Node only, no dependencies (N1). |
| `generate.test.mjs` | `node --test design/generate.test.mjs`. |

## The rule

**Change the source and run the generator. Never edit a generated file.**

```sh
node design/generate.mjs           # write
node design/generate.mjs --check   # what verify.sh and CI run
```

Each generated file says so on its first line, except the JSON one, which cannot. `--check` fails when one differs from what the
sources would write, so a hand edit and a forgotten run both stop the build. The generated
files are committed: the Android build needs no Node, and a diff shows what a change does on
each client.

Generated today:

- `android/.../ui/theme/Tokens.kt`, `android/.../res/values/colors.xml`
- `android/.../res/values/strings.xml`, `android/.../res/values-af/strings.xml`
- `web/src/design/tokens.css`, `web/src/design/tokens.ts`
- `web/src/i18n/messages/en.ts`, `web/src/i18n/messages/af.ts`
- `server/src/email/palette.ts`
- `ios/DielysCore/Sources/DielysDesign/Tokens.swift`, `.../DielysDesign/Words.swift`
- `ios/Dielys/Assets.xcassets/LaunchBackground.colorset/Contents.json`, the launch screen's colour

Not generated: `server/public-static/*.css` (the public site has no build step), the web
manifest and `index.html` theme colours, and the two composited greys per scheme in the email
template. Those are still typed by hand.

## words.json

One entry per thing said. An entry names where it goes: `android` is the resource name, `web`
is the message key, and either may be a list when several names say the same thing.

```json
{
  "android": "auth_delivered_message",
  "web": "signin.delivered",
  "params": { "email": "text" },
  "en": "Delivered to {email}. Open it on this device to continue.",
  "af": "Afgelewer aan {email}. Maak dit op hierdie toestel oop om voort te gaan."
}
```

- **A string both clients show is one entry.** If the two clients word it differently, it is
  two entries until someone decides which wording wins. The migration on 2026-12-25 changed no
  wording, so many near-pairs are still separate (`share_who_for` and `sharing.whoFor`, for
  one). Joining a pair is a decision about what a person reads, not a cleanup.
- **Params are named**, `{email}`, in both languages. `params` lists them with a type, `text`
  or `number`. On Android a param becomes `%1$s` or `%1$d` by its place in `params`, so the
  order there is the contract with the Kotlin call site; do not reorder it without changing
  the call. The web takes them by name.
- **A plural** has `one` and `other` under each language and takes only `{n}`. It becomes a
  `<plurals>` on Android and `key.one` / `key.other` on the web.
- **`text` instead of `en` and `af`** is a string that is the same in every language: the
  name, the saying. Android gets it as `translatable="false"`.
- **Every translated entry needs both languages.** There is no falling back to English: eight
  Android strings had done that unnoticed until the words were moved here.
- **`note`** is for whoever changes the string next. It is written into `strings.xml` as a
  comment and goes nowhere else.
- Entries are in the Android file's old order, then the web-only ones. The web files sort by
  key, so order here only matters to a reader.

## tokens.json

- `palette` names every colour once. `roles` say which palette colour a use takes in each
  scheme; a role may give a colour an `alpha` instead of naming it plain.
- Roles are named as Material names them (`primary`, `onSurface`), which is what both clients
  already used. On the web a role is `--color-<role>`, on Android `LightRoles.<Role>` and
  `DarkRoles.<Role>`.
- `accents` is the list colours **in the order they are handed out**. A list stores an index
  into it, so reordering or shortening it recolours people's lists. `ACCENT_COUNT` in
  `android/.../domain/Accents.kt` and `web/src/domain/accents.ts` must equal its length; a
  test here holds it at eight.
- `radii` holds only sizes both clients already agreed on. There is no shared spacing scale,
  and adding one would change how both clients look.

## The iPhone's files

The iPhone app has no names of its own in `words.json`. It gets **every** entry, as Swift:

- A string is a property of `Words`, one with params is a function (`shareSent(email:title:)`)
  and a plural is a function of the count. A missing argument, or a string that was removed,
  is then a compile error, and it is one on Linux, where the package is tested.
- The name is the Android name in camelCase (`auth_delivered_message` becomes
  `authDeliveredMessage`), or the web key (`signin.delivered` becomes `signinDelivered`) for
  an entry Android does not have.
- Where the two clients word the same thing differently and the names meet (`help_lists_body`
  and `help.listsBody`), the iPhone gets the Android wording: it is a phone, and that wording
  says "tap". A wording of its own for the iPhone is a new entry.
- It is Swift code and not an Xcode string catalogue, which ADR 0022 expected. A catalogue is
  looked up by a string key at run time and can only be checked on a Mac.
- `Words` is given its language by the app. There are two (`pick(en, af)`); a third language
  means changing the renderer, not only the list at the top of `generate.mjs`.
- The colours are `RGBA` values, plain numbers, because the package has no SwiftUI in it. The
  app turns one into a colour it can draw with.

## Adding a client

A new client gets a renderer in `generate.mjs` and its paths in `outputs()`. Its entries in
`words.json` then name their key there the way they name `android` and `web`, unless, like the
iPhone, it takes every entry under a name that can be worked out.
