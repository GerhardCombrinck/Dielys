# App Store Connect answers

Ready-to-paste answers for the iPhone app's page, written against what version 1.0.0 does. The
counterpart of [the Play answers](../play/README.md). When the app changes (a new SDK, a new
kind of data, a new permission), update this file in the same change, then App Store Connect.

The owner approved the store page's text and pictures on 2027-01-02. The text,
the pictures and the version were entered in App Store Connect the same day; it has not been submitted.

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

## Only the owner can do these

- The **EU trader status** (Business → Digital Services Act). It is a legal statement about the
  company. Without an answer the app is not offered in the EU.
- Confirm the **App Privacy** and **age rating** answers below: they are statements to Apple.
- Make the review account, and put its address and password into **App Review Information**.
- Press **Add for Review** and **Submit**, or say that it may be done.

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

**Sign-in required:** yes, with an account made for Apple's reviewers that has a password. The owner
made it and keeps its password; it is not the account Google's reviewers use, which signs in with a
code. Keep it on a mailbox somebody reads, and do not delete it between reviews.

**Notes**

```
To sign in with the account above: on the first screen choose "Password", enter the email address and password, and tap "Sign in".

Create a list and add items to it. To try sharing, open a list's share option and invite any other email address.

The account can be deleted under Settings. Please do that last.
```
