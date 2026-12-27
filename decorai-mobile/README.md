# DecorAIt for iOS and Android

Native apps for [decorait.app](https://decorait.app): SwiftUI on iOS, Jetpack Compose on Android, and one Kotlin core
that both share. They talk to the server in `../decorai`; nothing here changes it.

| Folder | What it is |
| --- | --- |
| `core/` | Shared Kotlin: styles and design tokens, sign-in, the server's API, storage on the phone |
| `android/` | The Android app (Android 10 and up) |
| `ios/` | The iOS app (iOS 18 and up) |
| `tools/` | Copies styles and their photos, tokens, sample rooms and test cases from the web app |

So far: accounts, and deleting one; redesigning a room from a photo or a sample room (pick a style or match the look of another photo, colors and items, generate, compare versions, type changes); a "Room changed" note when a new version moved a wall, window or door, with another try that puts it back; saving designs and rooms to the account, looking at a saved design's details, and opening them from the library; saving a picture to the phone, and sharing it as a before-and-after or a public link; Quick Edit, a typed change to the photo as it is; tapping or brushing one thing in a picture to remove, change or paint it; dragging and rotating the furniture (Rearrange); seeing a version in another light; upscaling a version to HD; Shop this look, with each piece in the picture numbered to shop for, swap, remove or keep; the design sheet, a PDF made on the phone; and a feng shui report on the photo or a version, whose suggestions can be applied one at a time or all at once; and floor plans: walls, rooms, doors, windows, stairs, furniture and labels drawn by hand or over a picture, with sizes, feng shui, saving to the account, PNG, SVG and layout files, and a photo-like render of any room; reading a plan from a DXF or PDF file, on the phone, with a look through what was found before it's used; and woodworking: boards from a lumber list put together in 3D, moved, turned, lined up and copied, with a cut list, what to buy and how to cut it, CSV and PNG files, and projects saved to the account; and buying token packs and the monthly plan through the App Store and Google Play.

## Running

Debug builds use a server on this Mac at port 3001 (`npm run dev:server` in `../decorai`).

**Android:** open this folder in Android Studio and run `android`, or:

```bash
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
./gradlew :android:installDebug
```

**iOS:** open `ios/DecorAIt.xcodeproj` and run. Xcode builds the Kotlin core itself, with Android Studio's Java if there's
no other. On an iPhone, choose your team under Signing & Capabilities first.

**Another server:** set `API_BASE_URL` in `ios/Config/Debug.xcconfig`, or pass `-Pdecorait.debugApiBaseUrl=…` to Gradle.
Release builds use `https://www.decorait.app`. Not without `www`: that address redirects, and requests that send something don’t follow it.

**Rearrange** follows the server's `REARRANGE` setting. Left unset (`preview`), only debug builds show it; `on` shows it to
everyone and `off` to no one. It needs the server's `OPENAI_API_KEY`, and rotating also needs `REPLICATE_API_KEY`.

**Shop this look** follows the server's shop settings, and needs its `ANTHROPIC_API_KEY` to read the pieces in a picture. Without
it, the list comes from the style and items chosen, and there are no numbers. **Upscaling** needs `REPLICATE_API_KEY`.

**Room changed** asks the server's `/api/structure-check`, which needs its `ANTHROPIC_API_KEY`. Without an answer nothing is shown.
The answer stays on the phone: the account's rooms don't keep it, on the web either.

**Feng shui** needs the server's `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` to read the room. A report is asked for once for each
picture and kept: with the version (and the saved room, as on the web), or on the phone for the photo itself.

**Floor plans** need a subscription for everything but walls, as on the web. A room render sends a plain 3D picture of the room,
drawn on the phone, and uses one premium generation. Drawing, feng shui and exports work without a connection.

**Woodworking** needs an account but no subscription, and only opening and saving use the network. The boards are drawn by the
phone's graphics chip (OpenGL on Android, Metal on iOS); `WoodScene` in the core holds the colors and lights, and draws the exported picture.

## Tests

```bash
./gradlew :core:jvmTest :core:iosSimulatorArm64Test :android:lintDebug
```

The App Store tests buy from Apple's practice store, set up in `ios/Tests/Practice.storekit`:

```bash
xcodebuild test -project ios/DecorAIt.xcodeproj -scheme DecorAIt -destination 'platform=iOS Simulator,name=iPhone 18 Pro'
```

## Buying

**Nothing is for sale until the server says it can record it.** Until then the apps show no prices, and running out says so as it did
before. Turning it on is in `../decorai/README.md`, "Selling in the apps".

| Product | Kind | App Store Connect and Play Console id |
| --- | --- | --- |
| 10, 20 and 50 tokens | Consumable / one-time | `app.decorait.tokens.10`, `.20`, `.50` |
| Monthly plan | Auto-renewing, one month | `app.decorait.plan.monthly` |

Prices come from the stores.

**What the apps expect of the server**

1. `GET /api/config` adds `"storePurchases": ["apple", "google"]`: the stores whose purchases it can record.
2. `POST /api/purchases`, signed in, with `{ "store": "apple" | "google", "product": "<id>", "receipt": "…" }`. The receipt is Apple's
   signed transaction, or Google's purchase token. The server must check it with the store, and that it was bought by this account
   (Apple's `appAccountToken`, Google's obfuscated account id: both are the account's Supabase user id).
   The same receipt will be sent more than once and must count once.

   | Answer | What the app does |
   | --- | --- |
   | 2xx | It's recorded: finishes the purchase with the store |
   | 409 `OTHER_ACCOUNT`, 409 `NOT_PAID`, 422 `INVALID_PURCHASE` | Says why |
   | Anything else | Keeps the purchase, and tries again each time the app opens |

3. `/webhook/apple` and `/webhook/google` hear from the stores about renewals, cancellations and refunds.

Deleting an account can't cancel a plan bought in a store: only the person can. The apps say so before and after, with a link to the store.

Google refunds a purchase that isn't finished within three days, so the server should be able to answer before then.

**Trying it.** Xcode runs the app with the practice store. On Android, `-Pdecorait.practiceStore=true` gives a debug build one of its own;
release builds don't contain it. Real Google Play purchases need the app in the Play Console, with a license tester signed in on the phone.
Neither practice store's receipts would pass a real server's check.

## Keeping up with the web app

Styles, colours, tokens and the expected results in the `…ParityTest` files, and the furniture and lumber lists, are generated from `../decorai/src`. After changing them there:

```bash
node tools/sync-from-web.mjs
```

`--check` changes nothing, and fails if they're out of date.

The drawings that DXF and PDF reading is tested on are the web app's own and those in `tools/plans/`, which
`node tools/make-plan-files.mjs` makes. The tables of font letters and widths come from pdf.js (Apache License 2.0).

## Before sign-in works with the real accounts

In Supabase, under Authentication → URL Configuration, add `app.decorait://auth` to the redirect URLs. Google, Apple and
email sign-in links come back to the app through it. Email and password works without it.
