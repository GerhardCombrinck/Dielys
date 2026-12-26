# Parity

One row per thing a person can see or do, one column per client. [ADR 0022] asks for this
table. It is updated as part of finishing a feature, in the same change, and it is the
replacement for the paragraph in `AGENTS.md` that lists by hand what each client lacks.

It is also the build list for the iPhone app's screens. Go down it row by row: the Android and
Web cells link to the file to read for how the feature behaves.

What a cell says:

- `yes`: built, and a person can reach it.
- `no`: not there.
- `partial`: some of it. Notes say what is missing.
- `n/a`: does not apply on that platform. Notes say why.
- `logic only` (iPhone): the action exists in the `ios/DielysCore` package and is tested there,
  with the storage, the network client and the sockets under it, but there is no screen for it.
  Notes name the function. See "Not here yet" in [ios/AGENTS.md].
- `?`: could not be told from the code.

Last checked against the code on 2026-12-26. The iPhone app has one placeholder screen
([RootView.swift]) and no real screens, so its column has no `yes`. A `partial` there means
the placeholder screen does it and nothing else does. Nothing under `ios/Dielys/` has run on
a phone or a simulator.

A word that only one client shows is a hint that a feature is on one client only:
`design/words.json` gives each string its Android name and its web key.

## Signing in and account

| Feature | Android | Web | iPhone | Notes |
|---|---|---|---|---|
| Sign-in screen: one email field, "Email me a link" | yes [AuthScreen.kt] | yes [SignInPage.tsx] | logic only | [ADR 0005]. The account is made on the first sign-in; there is no sign-up step. Android's states are in [SessionViewModel.kt]. iPhone: `APIClient.requestMagicLink(email:purpose:)`. The placeholder screen signs in by password only. |
| Tapping the emailed link signs in | yes [MainActivity.kt] | yes [MagicLinkPage.tsx] | no | Android takes `https://dielys.com/magic` as an App Link. Nothing ties that address to an iPhone app yet: no associated domain and no `apple-app-site-association` file. `APIClient.signIn(linkToken:deviceId:password:)` would take the token. |
| Six-digit code, typed on the "check your email" screen | yes [AuthScreen.kt] | yes [SignInPage.tsx] | logic only | [ADR 0008]. The field is on the same screen, not a second step. iPhone: `APIClient.signIn(email:code:deviceId:password:)`. |
| "Check your email" changes to "delivered" | yes [SessionViewModel.kt] | yes [SignInPage.tsx] | logic only | Asks `GET /auth/magic/status` every 10 s, at most 18 times. iPhone: `APIClient.magicLinkStatus(requestId:)` asks once; nothing repeats it. |
| Resend the link, after a 60 s wait | yes [AuthScreen.kt] | yes [SignInPage.tsx] | no | Gone once the email is confirmed delivered. iPhone: a second `APIClient.requestMagicLink` would resend; nothing counts the wait. |
| "Use a different email" | yes [AuthScreen.kt] | yes [SignInPage.tsx] | no | |
| Sign in with a password | no | yes [SignInPage.tsx] | partial | [ADR 0019]. Android has no password screen; `signIn` in [SessionRepository.kt] is unused. iPhone: placeholder screen only, `APIClient.signIn(email:password:deviceId:)` through `signIn` in [AppModel.swift]. |
| Choose a password at sign-in (a first one, or a forgotten one) | no | yes [SignInPage.tsx] | logic only | The email flow again, with the password carried along. The code saves it. iPhone: `APIClient.requestMagicLink(email:purpose:)` with `.setPassword`, then `APIClient.signIn(email:code:deviceId:password:)`. |
| "Set your password" link from the email | no | yes [PasswordLinkPage.tsx] | no | This link opens the web client on every platform ([ADR 0018]). |
| Set or change the password in Settings | no | yes [PasswordSettings.tsx] | logic only | Changing one asks for the current one. iPhone: `APIClient.passwordStatus()` and `APIClient.setPassword(_:currentPassword:)`. |
| Remembers which way this device signed in last | n/a | yes [uiPrefs.ts] | no | Android has one way in. |
| Stays signed in between runs | yes [SessionStore.kt] | yes [SessionContext.tsx] | partial | Web shows the local lists before the refresh has answered. iPhone: placeholder screen only. `KeychainTokenStore` keeps the session and `load` in [AppModel.swift] reads it at start. The keychain has never been called. |
| Goes back to sign-in when the server ends the session | partial | yes [SessionContext.tsx] | partial | Android clears the session but the screen stays until the app restarts. See "Differences that look accidental". iPhone: placeholder screen only. `APIClient.onSessionEnded` calls `sessionEnded` in [AppModel.swift], which keeps what is on the phone and shows sign-in. |
| Sign out | yes [SettingsScreen.kt] | yes [SettingsPage.tsx] | partial | Android keeps the lists and unsent edits on the phone. Web erases them. iPhone: placeholder screen only. `signOut` in [AppModel.swift] erases them too (`AppSession.close(erase:)`), then `APIClient.signOut()`. |
| Delete the account, from Settings | yes [SettingsScreen.kt] | yes [SettingsPage.tsx] | logic only | [ADR 0007]. Wipes this device too ([AccountRepository.kt]). The App Store requires it in the app. iPhone: `deleteAccount` in [AppModel.swift] asks the server, then wipes the phone (`AppSession.close(erase:)`). No screen calls it. |
| Delete the account without signing in, by an emailed link | n/a | yes [DeleteAccountPage.tsx] | n/a | Public pages that serve every platform. On a deployment the pages in `server/public-static/account/` answer. |
| Account email shown in Settings | yes [SettingsScreen.kt] | yes [SettingsPage.tsx] | no | Kept from when it was typed; the server never sends it back. iPhone: `AuthTokens` does not keep it. |

## Lists overview

| Feature | Android | Web | iPhone | Notes |
|---|---|---|---|---|
| Lists screen: the name, the saying, Help and Settings buttons | yes [ListsScreen.kt] | yes [HomePage.tsx] | partial | The saying is Afrikaans in every language. iPhone: placeholder screen only: the name and a plain list of the lists' names, with no saying, no Help and no Settings button. |
| Create a list | yes [ListsScreen.kt] | yes [HomePage.tsx] | logic only | `Repository.createList`. Android: a "New list" row, then a name dialog. Web: a field at the bottom. |
| Open a list | yes [DielysApp.kt] | yes [App.tsx] | no | |
| Rename a list from its menu | yes [ListsScreen.kt] | yes [HomePage.tsx] | logic only | `Repository.renameList`. Android: a dialog. Web: in the row. |
| List colour, eight to pick from | yes [AccentPicker.kt] | yes [HomePage.tsx] | no | Kept on the device, never synced ([ListAccents.kt], [accentStore.ts]). A new list gets the least used colour. Not in `DielysCore`. iPhone: `Accents.all` in `DielysDesign` has the eight colours; nothing keeps a list's choice or picks one. |
| Reorder the lists by drag | yes [Reorder.kt] | yes [useDragReorder.ts] | logic only | `Repository.moveList`. The order belongs to the account. Both scroll near the screen edge. |
| Count of open items on each row | yes [ListsScreen.kt] | yes [HomePage.tsx] | partial | iPhone: placeholder screen only, counted in [RootView.swift]. |
| People icon on a shared list's row | yes [ListsScreen.kt] | yes [HomePage.tsx] | no | Opens the member list. `LocalList.memberCount` says when to show it. |
| Archive a list (owner only) | yes [ListsScreen.kt] | yes [HomePage.tsx] | logic only | `Repository.archiveList`. [ADR 0014]. The screen hides it from non-owners; the logic does not check. |
| Archived section, folded under the other lists | yes [ListsScreen.kt] | yes [HomePage.tsx] | no | Not part of the drag order. |
| Restore an archived list, asking whether to untick everything | yes [ListsScreen.kt] | yes [HomePage.tsx] | logic only | `Repository.restoreList(_:untick:)`. Only asked when something is ticked. |
| Delete a list (owner only), with a confirm | yes [ListsScreen.kt] | yes [HomePage.tsx] | logic only | `Repository.deleteList`. [ADR 0006]. |
| Leave a list (anyone but the owner), from its menu | yes [MembersViewModel.kt] | yes [useSharing.ts] | logic only | Shown in place of Delete. A call to the server, not a queued edit. iPhone: `APIClient.removeMember(_:from:)` with the account's own id. |
| Empty state: no lists yet | yes [ListsScreen.kt] | yes [HomePage.tsx] | no | Android adds a "Create your first list" button. |
| Loading state on the first sync | yes [ListsViewModel.kt] | yes [useListsOverview.ts] | no | A list is not shown until its name has arrived. Android stops waiting after 8 s and says the rest are coming. |
| "Not synced yet" under a list made offline | yes [ListsScreen.kt] | no | no | `Replica.isUnclaimed` could feed it. |

## Inside a list

| Feature | Android | Web | iPhone | Notes |
|---|---|---|---|---|
| Header: back, colour dot, list name | yes [TaskListScreen.kt] | yes [ListPage.tsx] | no | Stars and tick boxes wear the list's colour. |
| Rename the list by tapping its name | yes [ListTitle.kt] | yes [ListPage.tsx] | logic only | `Repository.renameList`. Not on an archived list. |
| Add an item from the bar at the bottom | yes [TaskListScreen.kt] | yes [ListPage.tsx] | logic only | `Repository.addTask`. |
| New items land at the top (under the starred ones) or at the bottom | yes [TaskListViewModel.kt] | yes [ListPage.tsx] | logic only | `addTask(to:title:atTop:)`. The choice is made in Settings. |
| Preview row while typing, and a glow on the item just added | yes [TaskListScreen.kt] | no | no | Android issue #62. |
| Tick an item off; it moves to Done | yes [TaskListScreen.kt] | yes [ListPage.tsx] | logic only | `Repository.setDone`. |
| Untick an item in Done | yes [TaskListScreen.kt] | yes [ListPage.tsx] | logic only | `Repository.setDone`. |
| Chime on ticking off | yes [TickChime.kt] | yes [tickChime.ts] | no | One WAV for both. Android stays quiet when the ringer is off. |
| Done section: a count, folds away, fold remembered per list | yes [TaskListScreen.kt] | yes [ListPage.tsx] | no | A done row shows only its tick and its words. `Ordering.done` picks the rows. |
| Star and unstar; a starred item goes to the top | yes [TaskListScreen.kt] | yes [ListPage.tsx] | logic only | `Repository.setStarred`. Android lights the row and follows it up (#58). |
| Edit an item's words (tap the words, or Edit in its menu) | yes [TaskListScreen.kt] | yes [ListPage.tsx] | logic only | `Repository.renameTask`. Android edits in the bottom bar (#63). Web edits in the row. |
| Delete an item, from its menu | yes [TaskListScreen.kt] | yes [ListPage.tsx] | logic only | `Repository.deleteTask`. No confirm and no undo on either. |
| Move an item to another list | yes [MoveToListDialog.kt] | yes [MoveToListDialog.tsx] | logic only | `Repository.moveTask(_:toList:atTop:)`. [ADR 0015]. Archived lists are not offered. |
| Reorder items by drag | yes [Reorder.kt] | yes [useDragReorder.ts] | logic only | `Repository.moveTask(_:after:before:)`. Unticked items only. |
| An archived list opens read-only, with a note saying so | yes [TaskListScreen.kt] | yes [ListPage.tsx] | no | A rule of the screen. The logic does not refuse an edit. |
| Empty state: nothing on this list | yes [TaskListScreen.kt] | yes [ListPage.tsx] | no | |
| Loading state before the list has arrived | yes [TaskListScreen.kt] | yes [useTaskBoard.ts] | no | Not the same as empty (#65). |
| Voice input: hold a button and say what to add | no | no | no | [ADR 0016], [VOICE.md]. Switched off on 2026-12-24. Android keeps the code behind `VOICE_ENABLED = false` ([VoiceButton.kt]): no button, no "Correct dictation", no microphone permission. The server has `VOICE_CLEANUP` off. Web never had it. |

## Sharing and members

| Feature | Android | Web | iPhone | Notes |
|---|---|---|---|---|
| Invite somebody by email (owner only) | yes [ShareDialogs.kt] | yes [SharingDialogs.tsx] | logic only | The server mails the invite. It works for that address only, for seven days. iPhone: `APIClient.createInvite(listId:email:listTitle:)`. |
| "How sharing works" link in the invite dialog | yes [ShareDialogs.kt] | yes [SharingDialogs.tsx] | no | Opens Help at its sharing section. |
| Open an invite link and join the list | yes [ListsViewModel.kt] | yes [InvitePage.tsx] | logic only | Android asks first; web joins at once. Android takes `https://dielys.com/invite` and `dielys://invite`. iPhone: `APIClient.acceptInvite(token:)` joins. Nothing opens the app from the link: no associated domain and no address scheme of its own. |
| An invite tapped before signing in is kept until after | yes [PendingInvite.kt] | yes [pendingInvite.ts] | no | Web keeps it for that tab only. |
| Joining: progress, and why it was refused (expired, wrong address) | yes [ShareDialogs.kt] | yes [InvitePage.tsx] | no | Android waits until the list is really on the phone (#61). |
| Member list: who is on the list, with the owner and "you" marked | yes [MembersDialog.kt] | yes [SharingDialogs.tsx] | logic only | Asked from the server each time, never kept. iPhone: `APIClient.members(of:)`. |
| Remove a member (owner only), with a confirm | yes [MembersDialog.kt] | yes [SharingDialogs.tsx] | logic only | iPhone: `APIClient.removeMember(_:from:)`. |
| Leave from the member list, with a confirm | yes [MembersDialog.kt] | yes [SharingDialogs.tsx] | logic only | iPhone: `APIClient.removeMember(_:from:)` with the account's own id. |

## Notifications and background

| Feature | Android | Web | iPhone | Notes |
|---|---|---|---|---|
| Bell on a shared list: choose which changes to hear about (added, ticked, deleted, changed) | yes [NotifyDialog.kt] | yes [NotifyDialog.tsx] | logic only | `Repository.setNotify`. [ADR 0012]. Per account and per list, off until chosen. Web says they arrive on the phone. |
| A notification when somebody else changes a list | yes [ListNotifier.kt] | no | logic only | Written on the phone after the sync, never carried in the push (M1). One per list, naming who did it. iPhone: `Replica.apply` records each line in the same write as the change ([Activity.swift]), `ListNotifier.postPending` composes one notification per list from the replica, and `SystemNotificationPoster` shows it. None has been shown on a phone. |
| Asks for the notification permission the first time one is turned on, and says when they are blocked | yes [NotifyDialog.kt] | n/a | no | Web shows no notifications. iPhone: `SystemNotificationPoster.requestPermission()` exists and nothing calls it. |
| Tapping a notification opens its list; opening the list clears it | yes [DielysApp.kt] | n/a | logic only | iPhone: `AppSession.opened(listId:)` clears it, and [AppDelegate.swift] calls that on a tap. There is no list screen to open. Never run. |
| A wake push starts a sync | yes [PushHandler.kt] | n/a | logic only | FCM, data only. A browser has the account socket in its place. iPhone: the server sends a background push through Apple's push service ([ADR 0023]) to the token `AppSession.registerForPush(deviceToken:environment:)` gave it. [AppDelegate.swift] checks it is a `WakePush` and calls `AppSession.wake()`. No push has been sent to Apple and the handler has never run. |
| Sync in the background on a timer | yes [SyncWorker.kt] | n/a | logic only | Every 30 minutes unless changed. A browser has no background worker. iPhone: [AppDelegate.swift] asks the system for a background refresh task 30 minutes after the app leaves the screen (`scheduleRefresh`), and the task calls `AppSession.wake()`. Written, never run. The system decides when, and the background sync setting is not read. |
| "An update is ready" bar with Restart | yes [AppUpdates.kt] | n/a | n/a | Play's in-app update (#88). The web client loads a new build on its next open. |

## Settings

| Feature | Android | Web | iPhone | Notes |
|---|---|---|---|---|
| Settings screen | yes [SettingsScreen.kt] | yes [SettingsPage.tsx] | no | Reached from the lists screen and from inside a list. |
| New items go to: Top or Bottom | yes [UiPrefs.kt] | yes [uiPrefs.ts] | no | Kept on the device. iPhone: `addTask(to:title:atTop:)` takes the choice; nothing keeps it. |
| Tick sound on or off | yes [UiPrefs.kt] | yes [uiPrefs.ts] | no | On to begin with. Kept on the device. |
| Language: system default, Afrikaans or English | yes [AppLanguage.kt] | yes [I18nContext.tsx] | logic only | `design/generate.mjs` writes the iPhone's words in both languages (`Words` in `DielysDesign`). `words` in [AppModel.swift] follows the phone's language. Nothing lets a person choose. |
| Light and dark, following the system | yes [Theme.kt] | yes [theme.css] | partial | No switch in the app, on purpose. iPhone: placeholder screen only. The generator writes `Roles.light` and `Roles.dark` in `DielysDesign`, and [RootView.swift] picks by the system's setting. |
| Background sync: on or off, and how often | yes [SettingsScreen.kt] | partial [SettingsPage.tsx] | logic only | [ADR 0010]: held on the server. Android acts on it and takes any number from 15 minutes to a week. Web only changes the stored value, from a fixed list. iPhone: `APIClient.syncSettings()` and `APIClient.patchSyncSettings(_:)` read and change it. Nothing acts on it. |
| Privacy policy link | yes [SettingsScreen.kt] | yes [SettingsPage.tsx] | no | `https://dielys.com/privacy`. |
| App version | yes [SettingsScreen.kt] | yes [SettingsPage.tsx] | no | Not translated. Android adds the version code. |

## Offline and sync

| Feature | Android | Web | iPhone | Notes |
|---|---|---|---|---|
| Edits work with no connection and are sent later | yes [DielysRepository.kt] | yes [repository.ts] | logic only | [Repository.swift], the outbox in [Replica.swift], `SyncEngine.drain`. All three pass `protocol/fixtures/scenarios/`. |
| Lists are kept on the device between runs | yes [DielysRepository.kt] | yes [idb.ts] | logic only | Room, and IndexedDB. iPhone: `SQLiteStore` in `DielysStore`, opened by `openStore` in [AppModel.swift]. Never run on a phone. |
| The app starts with no signal | yes [MainActivity.kt] | yes [serviceWorker.js] | logic only | [ADR 0021] for the web. iPhone: `AppSession.init(tokens:store:environment:)` loads the stored lists before anything asks the network. Never run on a phone. |
| Sync when the app or tab comes back to the front | yes [SyncSockets.kt] | yes [store.tsx] | logic only | Web also when the browser comes back online. iPhone: `AppSession.becameActive()`, which [DielysApp.swift] calls when the scene becomes active. |
| A failed sync is tried again, waiting longer each time | yes [SyncWorker.kt] | yes [syncEngine.ts] | logic only | `SyncEngine.request`. |
| Changes arrive live on an open list | yes [SyncSockets.kt] | yes [useTaskBoard.ts] | logic only | `ListSocket`, made by `AppSession.listSocket(for:onStatus:)`, feeds `SyncEngine.receive`. No screen starts one, and `URLSessionSocket` under it has never connected. Android holds a socket per list while in front. Web holds one for the open list ([ADR 0009]). |
| Hears about changes made elsewhere when no list is open | yes [PushHandler.kt] | yes [accountSocket.ts] | logic only | `AccountSocket` feeds `SyncEngine.hint` while the app is in front, over the `Freshness` timer. In the background a wake push or the refresh task calls `AppSession.wake()`. Android: wake push, sockets, the timer. Web: the account socket ([ADR 0017]) over a timer ([freshness.ts]). |
| A list you were removed from, or that was deleted, goes away | yes [SyncEngine.kt] | yes [replica.ts] | logic only | `Replica.noteMemberships`. A list with unsent edits is kept. |
| Unsent and refused edits are shown | partial [SyncStatus.kt] | no | logic only | `Replica.pendingCount` and `stuckCount`. Android: an icon in a shared list's header only, amber for unsent and red for refused. Web keeps refused edits and shows nothing. |
| "Updating your lists" system notification during a background sync | yes [SyncWorker.kt] | n/a | n/a | What Android asks of work it runs at once. |
| Tabs of one browser stay in step | n/a | yes [store.tsx] | n/a | |

## Help, install and admin

| Feature | Android | Web | iPhone | Notes |
|---|---|---|---|---|
| Help screen, eight sections | yes [HelpScreen.kt] | yes [HelpPage.tsx] | no | The same sections and the same words on both. |
| "Get the app on Google Play" link | n/a | yes [AppFooter.tsx] | n/a | Not shown on an iPhone, or in a copy opened from a home screen. |
| "Add to Home Screen" steps on an iPhone or iPad | n/a | yes [AppFooter.tsx] | n/a | [ADR 0021]. [installAdvice.ts] decides who sees what. What an iPhone uses until its app ships. |
| Installs to a home screen and opens full screen | n/a | yes [manifest.webmanifest] | n/a | |
| Admin page: counts per account, delete an account | n/a | yes [AdminPage.tsx] | n/a | `/admin`, behind `ADMIN_TOKEN`. For whoever runs the service. English only. |

## Differences on purpose

[ADR 0022]: colour, the mark, the words and what each action does are the same everywhere.
Navigation, gestures, sheets and menus follow each platform. These differ and are meant to:

- **Where things open.** Android puts renaming a list, creating a list and picking a colour in
  dialogs. Web does them in the row or in the menu. The iPhone app should do what an iPhone
  does.
- **Editing an item.** Android moves the words to the bottom bar and greys the row (#63). Web
  edits in the row.
- **Starting a drag.** Android: a long press anywhere on the row. Web: a handle, a long press on
  touch, or Alt with the arrow keys.
- **Joining from an invite link.** Android asks first. Web joins as soon as a signed-in browser
  opens the link, because the server only lets the invited address through ([web/AGENTS.md]).
- **Signing out.** Android keeps the lists and unsent edits on the phone. Web erases them, since
  a browser may be shared ([ADR 0011]).
- **How a client hears about changes.** Android: a wake push, a socket per list while in front,
  and a background timer. Web: one account socket over a timer, and a list socket for the open
  list ([ADR 0017]).
- **Notifications.** Shown on the phone only. Web sets the choice and says where they arrive
  ([ADR 0012]).
- **The background sync setting.** Android acts on it. Web can only change it ([ADR 0010]).
- **Passwords.** Web only for now ([ADR 0019]), apart from the iPhone's placeholder sign-in.
  `docs/PLAN.md` keeps Android's as an open question.
- **Links.** Android takes the emailed links as App Links. On the web they are ordinary pages.
  The set-password link always opens the web client ([ADR 0018]).
- **Updates and installing.** The update bar is Play's. The install hints, the home-screen
  copy and the tab syncing belong to a browser.
- **The admin page and the signed-out deletion pages** are web pages for every platform.
- **The chime.** Android stays quiet when the ringer is off. A browser cannot tell.

## Differences that look accidental

Found while filling in the table. Nothing here was changed, and none of it was run: it is read
from the code.

- **A session the server has ended.** Android clears the stored session when a refresh is
  refused ([SessionRepository.kt], `refreshed`), but [SessionViewModel.kt] reads "signed in"
  once, when it is created, and only its own sign-in and sign-out change it. Only
  [SyncSockets.kt] watches the store. So the lists stay on screen and no longer sync until the
  app is restarted. Web signs out at once ([SessionContext.tsx], [client.ts]).
- **Refused edits nobody sees.** Web marks a refused edit and keeps it ([replica.ts],
  `markDead`, `stuckCount`), but no page reads the count. Android shows it only in a shared
  list's header ([NotifyDialog.kt], `SharedListActions`), so a refused edit on a list that is
  not shared is not shown there either.
- **Messages that skip `design/words.json`.** The invite failures in [ListsViewModel.kt]
  (`sendInvite`) and the member and invite failures in [useSharing.ts] are English text in the
  code. They show in English when the app is in Afrikaans.
- **Help text that no longer fits.** The Account section says "There is no password", and web
  has had one since [ADR 0019]. The Lists section tells Android users to "type a name in the
  box at the bottom" to make a list; Android has a "New list" row and a dialog
  ([ListsScreen.kt]). The Sharing section says "on the web or in the Android app" only.
- **After creating a list.** Web opens the new list ([HomePage.tsx], `handleCreate`). Android
  stays on the lists screen ([ListsViewModel.kt], `create`).
- **A list with no open items.** Android shows `0` on the row. Web shows nothing.
- **The archived fold.** Web remembers whether it is open ([HomePage.tsx]). Android forgets
  when the app is closed ([ListsScreen.kt], `archivedExpanded`). Both remember the Done fold.
- **Confirm wording.** Deleting a list: Android has one text for a shared list and one for a
  list of your own; web always says it is removed "for everyone on it". Leaving from the menu:
  web names the list in the question, Android does not. [ADR 0022] left such pairs to be
  settled.
- **The length of a sign-in code.** Android accepts more than six digits, for the Play review
  account ([SessionViewModel.kt], `canSubmitCode`). Web cuts the field at six
  ([SignInPage.tsx]), so that account cannot sign in there by code. This may be meant.

[ADR 0005]: adr/0005-passwordless-email-magic-link.md
[ADR 0006]: adr/0006-owner-only-list-delete.md
[ADR 0007]: adr/0007-account-deletion.md
[ADR 0008]: adr/0008-sign-in-code.md
[ADR 0009]: adr/0009-web-websocket-ticket-auth.md
[ADR 0010]: adr/0010-background-sync-setting.md
[ADR 0011]: adr/0011-web-local-first.md
[ADR 0012]: adr/0012-list-notifications.md
[ADR 0014]: adr/0014-archive-a-list.md
[ADR 0015]: adr/0015-move-a-task-to-another-list.md
[ADR 0016]: adr/0016-voice-input.md
[ADR 0017]: adr/0017-account-signal-socket.md
[ADR 0018]: adr/0018-public-site-and-app-host.md
[ADR 0019]: adr/0019-optional-password.md
[ADR 0021]: adr/0021-installable-web-client.md
[ADR 0022]: adr/0022-native-iphone-app.md
[ADR 0023]: adr/0023-apple-wake-push.md
[VOICE.md]: VOICE.md
[ios/AGENTS.md]: ../ios/AGENTS.md
[web/AGENTS.md]: ../web/AGENTS.md

[MainActivity.kt]: ../android/app/src/main/java/za/co/dielys/MainActivity.kt
[AppUpdates.kt]: ../android/app/src/main/java/za/co/dielys/AppUpdates.kt
[DielysApp.kt]: ../android/app/src/main/java/za/co/dielys/ui/DielysApp.kt
[SyncStatus.kt]: ../android/app/src/main/java/za/co/dielys/ui/SyncStatus.kt
[AuthScreen.kt]: ../android/app/src/main/java/za/co/dielys/ui/auth/AuthScreen.kt
[SessionViewModel.kt]: ../android/app/src/main/java/za/co/dielys/ui/auth/SessionViewModel.kt
[HelpScreen.kt]: ../android/app/src/main/java/za/co/dielys/ui/help/HelpScreen.kt
[ListsScreen.kt]: ../android/app/src/main/java/za/co/dielys/ui/lists/ListsScreen.kt
[ListsViewModel.kt]: ../android/app/src/main/java/za/co/dielys/ui/lists/ListsViewModel.kt
[AccentPicker.kt]: ../android/app/src/main/java/za/co/dielys/ui/lists/AccentPicker.kt
[ShareDialogs.kt]: ../android/app/src/main/java/za/co/dielys/ui/lists/ShareDialogs.kt
[MembersDialog.kt]: ../android/app/src/main/java/za/co/dielys/ui/lists/MembersDialog.kt
[MembersViewModel.kt]: ../android/app/src/main/java/za/co/dielys/ui/lists/MembersViewModel.kt
[Reorder.kt]: ../android/app/src/main/java/za/co/dielys/ui/reorder/Reorder.kt
[SettingsScreen.kt]: ../android/app/src/main/java/za/co/dielys/ui/settings/SettingsScreen.kt
[AppLanguage.kt]: ../android/app/src/main/java/za/co/dielys/ui/settings/AppLanguage.kt
[TaskListScreen.kt]: ../android/app/src/main/java/za/co/dielys/ui/tasks/TaskListScreen.kt
[TaskListViewModel.kt]: ../android/app/src/main/java/za/co/dielys/ui/tasks/TaskListViewModel.kt
[ListTitle.kt]: ../android/app/src/main/java/za/co/dielys/ui/tasks/ListTitle.kt
[MoveToListDialog.kt]: ../android/app/src/main/java/za/co/dielys/ui/tasks/MoveToListDialog.kt
[NotifyDialog.kt]: ../android/app/src/main/java/za/co/dielys/ui/tasks/NotifyDialog.kt
[TickChime.kt]: ../android/app/src/main/java/za/co/dielys/ui/tasks/TickChime.kt
[VoiceButton.kt]: ../android/app/src/main/java/za/co/dielys/ui/tasks/VoiceButton.kt
[Theme.kt]: ../android/app/src/main/java/za/co/dielys/ui/theme/Theme.kt
[DielysRepository.kt]: ../android/app/src/main/java/za/co/dielys/data/DielysRepository.kt
[SessionRepository.kt]: ../android/app/src/main/java/za/co/dielys/data/SessionRepository.kt
[AccountRepository.kt]: ../android/app/src/main/java/za/co/dielys/data/AccountRepository.kt
[ListAccents.kt]: ../android/app/src/main/java/za/co/dielys/data/ListAccents.kt
[PendingInvite.kt]: ../android/app/src/main/java/za/co/dielys/data/PendingInvite.kt
[SessionStore.kt]: ../android/app/src/main/java/za/co/dielys/data/local/SessionStore.kt
[UiPrefs.kt]: ../android/app/src/main/java/za/co/dielys/data/local/UiPrefs.kt
[ListNotifier.kt]: ../android/app/src/main/java/za/co/dielys/data/notify/ListNotifier.kt
[PushHandler.kt]: ../android/app/src/main/java/za/co/dielys/data/push/PushHandler.kt
[SyncEngine.kt]: ../android/app/src/main/java/za/co/dielys/data/sync/SyncEngine.kt
[SyncSockets.kt]: ../android/app/src/main/java/za/co/dielys/data/sync/SyncSockets.kt
[SyncWorker.kt]: ../android/app/src/main/java/za/co/dielys/data/sync/SyncWorker.kt

[App.tsx]: ../web/src/App.tsx
[theme.css]: ../web/src/theme.css
[SessionContext.tsx]: ../web/src/auth/SessionContext.tsx
[client.ts]: ../web/src/api/client.ts
[accountSocket.ts]: ../web/src/api/accountSocket.ts
[store.tsx]: ../web/src/data/store.tsx
[idb.ts]: ../web/src/data/idb.ts
[replica.ts]: ../web/src/data/replica.ts
[repository.ts]: ../web/src/data/repository.ts
[syncEngine.ts]: ../web/src/data/syncEngine.ts
[freshness.ts]: ../web/src/data/freshness.ts
[uiPrefs.ts]: ../web/src/domain/uiPrefs.ts
[accentStore.ts]: ../web/src/domain/accentStore.ts
[pendingInvite.ts]: ../web/src/domain/pendingInvite.ts
[installAdvice.ts]: ../web/src/domain/installAdvice.ts
[I18nContext.tsx]: ../web/src/i18n/I18nContext.tsx
[SignInPage.tsx]: ../web/src/pages/SignInPage.tsx
[MagicLinkPage.tsx]: ../web/src/pages/MagicLinkPage.tsx
[PasswordLinkPage.tsx]: ../web/src/pages/PasswordLinkPage.tsx
[PasswordSettings.tsx]: ../web/src/pages/PasswordSettings.tsx
[SettingsPage.tsx]: ../web/src/pages/SettingsPage.tsx
[DeleteAccountPage.tsx]: ../web/src/pages/DeleteAccountPage.tsx
[HomePage.tsx]: ../web/src/pages/HomePage.tsx
[ListPage.tsx]: ../web/src/pages/ListPage.tsx
[MoveToListDialog.tsx]: ../web/src/pages/MoveToListDialog.tsx
[NotifyDialog.tsx]: ../web/src/pages/NotifyDialog.tsx
[SharingDialogs.tsx]: ../web/src/pages/SharingDialogs.tsx
[InvitePage.tsx]: ../web/src/pages/InvitePage.tsx
[HelpPage.tsx]: ../web/src/pages/HelpPage.tsx
[AdminPage.tsx]: ../web/src/pages/AdminPage.tsx
[useListsOverview.ts]: ../web/src/sync/useListsOverview.ts
[useTaskBoard.ts]: ../web/src/sync/useTaskBoard.ts
[useSharing.ts]: ../web/src/sync/useSharing.ts
[AppFooter.tsx]: ../web/src/ui/AppFooter.tsx
[tickChime.ts]: ../web/src/ui/tickChime.ts
[useDragReorder.ts]: ../web/src/ui/useDragReorder.ts
[serviceWorker.js]: ../web/src/sw/serviceWorker.js
[manifest.webmanifest]: ../web/public/manifest.webmanifest

[Repository.swift]: ../ios/DielysCore/Sources/DielysCore/Data/Repository.swift
[Replica.swift]: ../ios/DielysCore/Sources/DielysCore/Data/Replica.swift
[Activity.swift]: ../ios/DielysCore/Sources/DielysCore/Data/Activity.swift
[DielysApp.swift]: ../ios/Dielys/DielysApp.swift
[AppDelegate.swift]: ../ios/Dielys/AppDelegate.swift
[AppModel.swift]: ../ios/Dielys/AppModel.swift
[RootView.swift]: ../ios/Dielys/RootView.swift
