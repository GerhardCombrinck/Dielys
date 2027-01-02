# The App Store: releasing, and the answers Apple has

How to release the next version, then the answers in App Store Connect, written against what
version 1.0.0 does. The counterpart of [the Play answers](../play/README.md). When the app
changes (a new SDK, a new kind of data, a new permission), update this file in the same change,
then App Store Connect.

**1.0.0 (build 5.1) was submitted for review on 2027-01-02**, and goes public by itself once
Apple approves it. Look in App Store Connect before assuming that it has.

| | |
|---|---|
| Seller | InVisionSoft (Pty) Ltd |
| Bundle ID | `za.co.dielys` |
| Version | 1.0.0 |
| Price | Free, no in-app purchases |
| Category | Productivity |
| Privacy policy | https://dielys.com/privacy |
| Support and marketing URL | https://dielys.com (the support address is at the bottom of the page) |
| Copyright | 2027 InVisionSoft (Pty) Ltd |

## Releasing the next version

Most of the first release was setup that is done once (the table below). The next one is this:

1. **Try it on Run Cloud**, and run `scripts/verify.sh` ([where to test
   what](../../ios/AGENTS.md#where-to-test-what)).
2. **Put the whole release in one pull request**: the change, the version, and this page if an
   answer changed. `main` takes only an up-to-date branch, so a second open pull request has to
   be rebased and checked again after the first is merged.
   - Raise `MARKETING_VERSION` in `ios/Dielys.xcodeproj/project.pbxproj`, in **both** places.
     Apple takes no more builds of a version it has approved. The build number looks after itself.
   - A new kind of data, SDK or permission changes **App Privacy** below and
     `server/public-static/privacy.html`.
   - A changed table in `SQLiteStore` is now a migration, because phones have version 1
     ([ios/AGENTS.md](../../ios/AGENTS.md#rules)).
   - Redraw the pictures only if the screens in them changed.
3. **Release the server and the privacy policy first, if they changed** (tag `web-v*`, which the
   owner approves). The App Store app talks to `dielys.com`, and merging to `main` only reaches
   dev.
4. **Merge, then build and upload** (about seven minutes, then a wait while Apple processes it):

   ```sh
   gh workflow run testflight-ios.yml --ref main
   ```

5. **In App Store Connect**, the app's page: add a version with the same number, say what is new,
   choose the build, save, then **Add for Review** and **Submit for Review**. The second is the
   one that sends it. The text, pictures, price, countries, privacy answers and reviewer account
   carry over. This step has not been done for an update yet: correct it here if it differs.
6. **Wait for Apple's email.** Apple says up to 48 hours. To swap the build in the meantime the
   version has to be removed from review first, and then submitted again.

The owner gives the go-ahead to submit, and is the one who types any password.

### What took time the first time

| What happened | Now |
|---|---|
| A job waited 15 minutes for an Apple silicon Mac and was cancelled by GitHub | Every Mac job runs on `macos-26-intel`. If one is cancelled all the same, re-run that job alone: `gh run rerun <run> --failed` |
| Signing failed with 401 after seven minutes, because a key id was saved wrong | `scripts/asc-key.mjs` checks the key in the first seconds of the run |
| The first upload was marked for internal testers only, so it could not go to the App Store | `testFlightInternalTestingOnly` is out of `ios/Config/ExportOptions.plist`. Leave it out |
| The pictures were drawn in a size Apple no longer asks for | `make-pictures.mjs` draws 1206 x 2622. Check the size named on the page before redrawing |
| The version page would not save | It wants a contact phone number. It has one now |
| It was not clear which account to give Apple | There is one made for this (see App Review Information) |
| The privacy answers were saved but not public | They have a **Publish** button of their own |
| The app was offered on Mac and Apple Vision Pro as well, where nobody has tried it | Both were switched off under Pricing and Availability. That does not disturb a review |
| The store page cannot be in Afrikaans | App Store Connect does not offer the language |

**From April 2027 Apple takes only builds made with Xcode 27 or later**, and the runner has 26.6.
A release after that needs a newer runner image in the workflows first.

## Set up once, by the owner

All done on 2027-01-02. They are statements to Apple, so a change to one is the owner's to approve.

- **EU trader status** (Business → Digital Services Act): trader. Without an answer the app is
  not offered in the EU.
- **Price and availability:** free, in 174 countries: all but mainland China, which asks for
  papers of its own. New countries are added by themselves. iPhone only.
- **Content rights:** No, the app shows nothing that belongs to somebody else.
- **App Privacy**, published, and the **age rating**, which came out at 4+.
- **Release:** automatic after approval.

## Store page

English only. App Store Connect has no Afrikaans. The app itself is in both.

**Subtitle** (30 max)

```
Shared lists for your home
```

**Promotional text** (170 max)

```
Put it on the list, and everyone at home sees it. Shared groceries, chores and packing lists that update as you tick.
```

**Keywords** (100 max)

```
shopping,grocery,list,shared,family,household,todo,chores,checklist,afrikaans,lys,inkopies,offline
```

**Description** (4000 max)

```
Die Lys is a simple list app for the people you live with.

Make a list for the groceries, the chores, or what to pack for the weekend, and share it with the people who need it. When someone adds or ticks off an item, everyone on the list sees it.

• Shared lists: invite someone by email, and you are both on the same list
• Live updates: with the list open, changes appear as they happen
• Works offline: add and tick items in the shop with no signal; they sync when you are back
• Notifications you choose: pick, for each list, what you want to hear about
• Star what matters: starred items stay at the top
• Drag to reorder, and give each list its own colour
• No password needed: sign in with a link or code sent to your email
• In English and Afrikaans, light and dark

No ads. No tracking. Your lists are yours, and you can delete your account at any time.

Die Lys is made in South Africa by InVisionSoft.
```

**Pictures:** `picture-1.png` to `picture-4.png` beside this file, in that order, as the
required "iPhone with Dynamic Island (medium display)" screenshots (1206 x 2622). `make-pictures.mjs` frames them and says how the captures are
made. None for iPad: the app is for iPhone only.

## App Privacy

**Do you or your third-party partners collect data from this app?** Yes. Each of these is
**linked to the user**, **not used for tracking**, and for **App Functionality** only:

| Section | Type | What it is |
|---|---|---|
| Contact Info | Email Address | The account; also how people on a shared list see who is on it |
| User Content | Other User Content | List names and items |
| Identifiers | User ID | The account's id on the server |
| Identifiers | Device ID | The random id the app makes, and Apple's push token |

Nothing else: no analytics, crash reporting or advertising SDK is in the app, and it asks for no
location, contacts, photos or microphone.

## Age rating

No to every question about violence, sex, language, drugs, gambling, horror and medical content.
No web browsing, no advertising, no purchases. If asked about content made by users: people see
only the lists they were invited to by email; there is no feed, search, public profile or chat.
The privacy policy says the app is not aimed at children under 13.

## Encryption

Already answered in the app (`ITSAppUsesNonExemptEncryption` in `ios/Config/Info.plist`).

## App Review Information

**Sign-in required:** yes, with an account on prod made for Apple's reviewers with
[`scripts/create-user.ts`](../../scripts/AGENTS.md#create-userts). Its address is on the version's page in
App Store Connect, and not here because this repository is public. The owner keeps its password. Don't delete it between reviews. If Apple says it cannot sign in, a reviewer may have
deleted the account, as the notes below allow: make it again.

It is not the account Google's reviewers use. That one signs in with a fixed code
([ADR 0008](../adr/0008-sign-in-code.md)), is never sent mail, and has no password.

App Store Connect shows this password in plain text to anyone who opens the page, so it must be
used for nothing else. Keep it out of screenshots.

**Notes**

```
To sign in with the account above: on the first screen choose "Password", enter the email address and password, and tap "Sign in".

Create a list and add items to it. To try sharing, open a list's share option and invite any other email address.

The account can be deleted under Settings. Please do that last.
```
