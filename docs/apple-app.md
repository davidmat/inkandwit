# The iPhone app

A native app for the iPhone, in SwiftUI, on the same API as the web app (epic [#58](https://github.com/davidmat/inkandwit/issues/58), decisions 1100 to 1103). The Mac app follows from the same code. It is in no store yet: it runs in the simulator, and on the owner's phone once it is signed on the owner's Mac.

## What it does

| Part | What it holds | State |
|---|---|---|
| 1 ([#564](https://github.com/davidmat/inkandwit/issues/564)) | Signing in, the Library, Search, Add with a link, the reader with highlights and notes | Built |
| 2 | Saving from the share sheet, with the page as Safari shows it, and files | Planned |
| 3 | Periodicals, the Bulletin, Chat and the Encyclopedia | Planned |
| 4 | Reading offline, videos, recordings, PDFs and books played and drawn in the app | Planned |
| 5 | Push, TestFlight and the App Store, then the Mac | Planned |

What is planned is in the epic, which each part's own issue details.

The tab bar has Reading, Reference and Search. Reading has Up next above its list, and Stacks and All beside it. A swipe to the right is an item's primary move (Done in Reading), a swipe to the left archives it, and a long press shows every move, sharing and Delete. What was done is said at the bottom with Undo for six seconds. Search finds items, highlights and notes; Encyclopedia pages join it with part 3.

The reader draws the text with `packages/reader`, as the web app does, and opens where the member stopped on any device. Selecting words offers **Highlight** and **Add note** in the system's own menu; pressing a highlight opens its note and the way to remove it. Details shows the summary, the key points, why it matters, the Topics and every highlight. A video, a recording or a PDF opens where it came from until part 4.

The account sheet links to Membership in the web app, where everything about an account is changed, and signs out.

## Signing in

The app holds no way to sign in of its own (decision 1102). **Sign in** opens the web app's sign-in in the system's sign-in sheet, so a passkey, Google and an invitation work as they do on the web, and any later way will too.

1. The app makes a secret (`verifier`) and opens the API's `GET /app-sign-in` with its SHA-256 (`challenge`) and a random `state`.
2. The page asks for the web app's sign-in when nobody is signed in there. Then it shows who is signed in and one link, which the member presses.
3. The link is the app's own scheme (`inkandwit://signed-in`, or `inkandwit-staging://`) with a code that works once, within two minutes, and the `state`.
4. The app sends the code with its secret to `POST /app/sessions` and gets a session of its own.

A custom scheme can be claimed by any app on a phone, which is why the code alone opens nothing: only the app that made the secret can use it (PKCE, RFC 7636). The session is a bearer token that starts with `app.` and lasts 180 days. It is kept in the Keychain of that phone alone and reaches no backup. Membership lists it under **Extension and assistants** as "iPhone app", with **Disconnect**; the app signs itself out with `DELETE /app/sessions`. Like the extension's session it can change nothing about the account.

The code is `apps/api/src/app-sign-in.ts` and `apps/apple/InkAndWit/AppModel.swift`.

## How it is made

`apps/apple` is a package of the workspace and an Xcode project.

| Place | What it is |
|---|---|
| `Shared/` | What the Mac app and the share extension will use too: the API, the session, and `Generated/` |
| `Shared/Generated/` | The Swift models from the API's OpenAPI document and the colours from the design tokens. `pnpm --filter @library/apple generate` rewrites them, and a test fails when they are behind |
| `InkAndWit/` | The iPhone app's screens |
| `reader/` | The page the reader's web view draws with, around `packages/reader` |
| `Config/` | Build settings: Debug is staging's app and Release production's, with their own names and ids, so both can be on one phone |
| `InkAndWitTests/`, `InkAndWitUITests/` | Tests of the code, and walks through the screens |

- **A new field or value in an API answer breaks no installed app** (decision 1103). A value of an enumeration the app does not know is kept as it came, and a field it does not know is ignored. A field that goes away, or that may now be empty, does break one: an app on a phone is updated days or weeks after a deploy, so the API keeps what `Shared/Generated/Models.swift` names until no installed version reads it.
- **To read one more kind of answer**, add its schema's name to the list in `scripts/swift.ts` and generate.
- **The web view never holds the session.** Swift reads the text and hands it over, and gives it a book's pictures through a scheme of its own, for that one kind of path. The page's content policy allows no request to an API and no script but its own, and asks for a text's pictures over HTTPS only.
- **Failures are the app's sentences** (decision 906), as on the web.
- **The project file lists no source files:** its folders are read from disk, so a new file needs no change there.
- Navigation, lists, menus, search and the tab bar are the system's, with the Riso inks, Bricolage Grotesque and Spectral ([Design system](design-system.md)). Text follows the size set on the phone.

## Building and testing

The workflow **iPhone app** builds the app and runs its tests in a simulator on GitHub's Mac runner, on every pull request that touches it (decision 1101). It signs nothing and publishes nothing. A test that failed is run once more in an app started anew, because a hosted Mac now and then stops answering for a minute; what fails twice fails the check. A failure is written as an annotation on the pull request.

The tests and the pictures use the demo library, which is made from the web app's own screen fixtures (`scripts/demo.ts`) and is only in the staging build. To see the screens a change draws, add the label `pictures` to the pull request: the workflow commits them to `apps/apple/screenshots/`. That commit starts no checks by itself; the next push does.

On a Mac with Xcode 26 or later:

- `pnpm --filter @library/apple build` makes the reader's page and the demo library. Run it before opening `apps/apple/InkAndWit.xcodeproj`, and after changing `reader/` or `packages/reader`.
- `pnpm --filter @library/apple test:ios` builds and tests the app in a simulator.
- The launch argument `-demo YES` opens the staging build on the demo library, without signing in.
- To run it on a phone, put the signing team in `apps/apple/Config/Local.xcconfig` (`DEVELOPMENT_TEAM = ...`), a file the repository ignores, and choose the phone in Xcode. A free Apple account is enough for one's own phone, for seven days at a time; TestFlight and push need the paid membership.
