# iOS app: handoff

Status as of 28 December 2026. This file lets a new Claude session pick up the
"ship Campus Clash as a real iOS app" work. Read it top to bottom before acting.

## Working within usage limits

This work runs on a personal account with tight Claude usage limits. Stretching
it over more days is fine; wasting a session is not.

- **One step per session** (steps 3-7 below). Split steps 4 and 5 into app side
  and server side. Before ending, update "Where things stand" and "Next actions"
  so the next session starts from this file, not from the old conversation.
- **Trust this file.** Don't redo the research or reopen the sources unless a
  step depends on a fact that may have changed (e.g. before submitting).
- **No subagents, deep research or multi-agent review** unless asked.
- **Search, then read a few lines.** Start from the code pointers below. CLAUDE.md
  lists the large files.
- **Run only the specs you changed**; the full suite once, before a PR.
- **Keep build and Simulator output small:** filter logs to errors, and prefer
  the accessibility tree to screenshots.
- **Hand over manual work.** Installs, portal clicks, signing, real-phone tests
  and App Store Connect forms are the owner's to do; give short instructions.
- **Model:** default to a mid-size model; move up only if login or push stalls.

### Code pointers (checked 28 Dec)

| For | Start at |
| --- | --- |
| Auth0 config and session | `server.js`, `const config` through `app.use(auth(config))` |
| iOS shell config | `ios-app/capacitor.config.json` |
| App sign-in | `modules/app-auth.js`, `public/app-signin.js` |
| Push storage and routes | `models/schemas/push.js`, `routes/users.js` (`/me/push`) |
| Push sending | `modules/push-notify.js`, `modules/push-delivery.js`, `modules/apns.js` (app) |
| Push opt-in UI | `public/push-alerts.js` |
| Profile UI | "Edit your profile" modal in `views/userHome.ejs` |
| Privacy and deletion | `views/privacy.ejs`, `modules/account-deletion.js` |
| Betting page | link in `views/partials/navbar.ejs`, route `/betting` in `server.js`, `modules/betting-member.js` |

## Where things stand

| Item | Status |
| --- | --- |
| Research and plan | Done (this file) |
| Apple Developer Program enrollment | **Approved** (seen 29 Dec), individual, valid through 29 Dec 2027 |
| Build Mac | Personal Mac is **Intel** (i7-9750H, macOS 26.7.3): cannot run Xcode 27 |
| Xcode 26.6 | Installed and selected (28 Dec). iOS 26.5 Simulator runtime ready |
| Test iPhone | iOS 27.2.1 |
| Step 3, the shell | **Done** (28 Dec): Capacitor 8.7.2 in `ios-app/`, builds and runs in the iPhone 17 Simulator |
| Login in the shell | Works in the Simulator: sign in and out against a local server, and sign in against campusclash.io (28 Dec) |
| Step 4, server side | **Done**, merged (PR 708) |
| Step 4, Auth0 setup | Done in dev and prod (28 Dec), including `AUTH0_NATIVE_CLIENT_ID` locally and on Heroku (owner-reported for prod) |
| Step 4, app side | **Done** (28 Dec): merged (PR 709) and deployed. Sign-out not retested against production |
| Step 6, privacy + account deletion | **Done** (29 Dec): merged (PR 711) and deployed; `/privacy` is live on campusclash.io. Deletion tested on dev, not on production |
| Step 5, push (app + server) | **Done** (29 Dec): merged (PR 714) and deployed. A test alert arrived on an iPhone 16 Pro and tapping it opened standings (owner-reported) |
| Shell fixes (part of step 7) | **Merged** (PR 713) and deployed; links, news sheet and swipe-back checked on campusclash.io in the Simulator (29 Dec). Camera needs a real phone |
| Step 7, polish | **Done** (29 Dec): merged (PR 716) and deployed. Checked in the Simulator against campusclash.io: no Betting in the menu, search closes on swipe-back, a team page clears the notch in landscape |

### Running the shell

- `npm install` then `npm run sync` in `ios-app/`; rerun `sync` after editing
  `capacitor.config.json`. Uses Swift Package Manager, so no CocoaPods.
- To test against a local server, set `server.url` to `http://localhost:3000`,
  `sync`, build, and **put it back to https://campusclash.io before committing**.
- Build `ios-app/ios/App/App.xcodeproj`, scheme `App`. The first build took
  about 8 minutes on the Intel Mac.
- Bundle ID `io.campusclash.app`. It can't change once registered with an App
  Store Connect upload. Signing with the push capability also registers it in
  the developer account.
- Icon and splash art come from `design/app-icon/make_ios_options.py --export`.

- The app's screen is created in `SceneDelegate.swift` (`ShellViewController`),
  not by `Main.storyboard`.

### Polish (step 7)

- Offline screen: native, in `SceneDelegate.swift`. Shows when a page fails to
  load for a network reason; **Try again** reloads that page. Checked in the
  Simulator against a dead local port.
- Betting: `modules/betting-member.js` treats the app as a non-member, so the
  nav link and My Team tile go and `/betting` redirects home.
- Safe areas: the app is forced to dark (light status bar text). `styles.css`
  insets the body for landscape.
- Icon: a cream letterman block C with the red script C through it (option F in
  `design/app-icon/ios-options.html`, owner's pick). The web icon is unchanged.
- Splash: the launch screen is plain navy, then `SplashView` in
  `SceneDelegate.swift` plays the collision and fades when the first page has
  loaded or failed (10 s at most). Still under Reduce Motion. Checked in the
  Simulator from a recording.
- Before step 10: sportsbook lines also show outside `/betting` (e.g. the team
  page's next game). Weigh that in the age rating answers.

### Sign-in endpoints (step 4)

1. `GET /auth/app/config` returns `authorizeUrl`, `clientId`, `redirectUri`
   (`io.campusclash.app://callback`) and `scope`.
2. The app makes a PKCE verifier, S256 challenge and `state`, and opens
   `authorizeUrl` with `response_type=code` in `@capacitor/browser`.
3. `@capacitor/app` catches the redirect. The app checks `state`.
4. The **web view** (not native code, because of the cookie) sends JSON
   `{ code, codeVerifier }` to `POST /auth/app/exchange` and gets `handoffUrl`.
5. The web view opens `handoffUrl`: lands on `/standings` signed in, or on `/`
   if refused. The code works once, for 60 seconds.

All of these answer 404 until `AUTH0_NATIVE_CLIENT_ID` is set.

### Auth0 setup (owner, in both the dev and prod tenants)

1. Applications > Create Application > **Native**.
2. Allowed Callback URLs: `io.campusclash.app://callback`.
   Allowed Logout URLs: `io.campusclash.app://logout`.
3. Connections tab: enable the same ones as the web app (Apple, Google,
   Username-Password-Authentication).
4. Advanced > Grant Types: Authorization Code must be on.
5. Actions > "Post Login Add Metadata": make sure it doesn't skip this client ID.
6. Set `AUTH0_NATIVE_CLIENT_ID` in `.env` (dev) and in Heroku config vars (prod).

### App side (step 4)

- The shell adds `CampusClashApp` to its user agent. For that web view only,
  `/login` and `/logout` redirect to `/auth/app/signin` and `/auth/app/signout`
  (`appEntry()`, mounted before the Auth0 router). Browsers are unaffected.
- `public/app-signin.js` runs the flow above with `@capacitor/browser` and
  `@capacitor/app`. The URL scheme is in `Info.plist`.
- Sign-out ends the web view session, then opens Auth0's `/v2/logout` in the
  sheet so the next sign-in asks again.
- Specs: `tests/AppAuth.spec.js`, `tests/AppSignInPage.spec.js`.

Still open:

- Invite links still open and are claimed in Safari; check that is acceptable.
- Sessions last 30 days idle, 90 days at most (`server.js`), for web and app.
- The sign-in page opens the login sheet by itself, once per launch.
- Not checked on a real iPhone (step 8). Only one sign-in method was tried in the
  Simulator, so try Apple, Google and email/password there.

### Privacy page and account deletion (step 6)

- `/privacy` is public (`views/privacy.ejs`). The contact address comes from
  `PRIVACY_CONTACT_EMAIL`; unset, it says to contact the commissioner.
- **My Team > Edit your profile > Delete account** calls
  `DELETE /users/me/account` (`modules/account-deletion.js`).
- It removes the Auth0 logins and personal details. Rosters, scores, picks and
  results stay as "Former manager". A draft in progress keeps them in its order.
- Auth0 is called first: if it refuses, nothing changes.
- The policy promises uploaded photos are erased from Cloudinary within 30 days.
  That is manual: the Activity log names the deletion, and the file URLs are in
  that `auditlogs` row's `meta.photos`.
- Specs: `tests/AccountDeletion.spec.js`.

Owner setup and testing (29 Dec):

- Auth0: the Machine to Machine app has `read:users` and `delete:users` in dev
  (checked with a token request) and prod (owner-reported).
- `PRIVACY_CONTACT_EMAIL` is set on Heroku (owner-reported).
- A throwaway manager was deleted on the local server: it signed out, its login
  left the dev tenant, and the database kept only a "Former Manager" record with
  no email or login, removed from the draft order. It had no league history and
  no photo, so neither of those paths has had a real run.

### Push in the app (step 5)

- App devices live in `pushSubscriptions` beside browser ones: `kind: 'apns'`,
  `endpoint: 'apns:<token>'`, no keys. Account deletion, "Turn off" and the
  `pushlogs` delivery log cover them unchanged.
- `modules/apns.js` sends over HTTP/2 with token auth. It tries production, then
  sandbox (Xcode builds), and remembers which worked in `apnsEnv`. A token is
  deleted only on 410, or `BadDeviceToken` from both.
- `public/push-alerts.js` uses the Capacitor plugin when it runs in the app, and
  opens the alert's page on tap. A build without the plugin says to update.
- Registering a phone removes it from any other account.
- The app reports taps but not arrivals, so the admin card shows untapped sends
  as unconfirmed and there is no "alerts aren't reaching this phone" banner.
- Live-game alerts expire after 15 minutes, Captain reminders at the lock.
- Score cards: `modules/alert-card.js` adds a `card` to app alerts. Two
  extensions in `ios-app/ios/App/` use it, so they need a new app build:
  `NotificationService` draws the card and attaches the team's logo (the small
  Lock Screen picture) and the card; `NotificationContent` shows the card on a
  long press. If anything fails, the alert still shows as text.
- Their bundle IDs are `io.campusclash.app.NotificationService` and
  `.NotificationContent`. Version and build number are set once, on the project,
  because all three must match.
- `NotificationContent` must link `UserNotificationsUI.framework` explicitly, or
  it crashes on launch and the card area is blank.
- `xcrun simctl push` skips these extensions. Send to the Simulator's own token
  through APNs sandbox instead. The logo thumbnail doesn't draw there (tried on
  iOS 26.5); check it on a phone.
- `npm install` in `ios-app/` is needed for `@capacitor/push-notifications`.
- Specs: `tests/Apns.spec.js`, `tests/PushAlertsApp.spec.js`.

Owner setup, done 29 Dec (owner-reported):

- `io.campusclash.app` is registered with Push Notifications, and signing works
  for an iPhone 16 Pro. The team is set in `project.pbxproj`.
- The APNs key is Sandbox & Production, and Apple accepted it on both. The `.p8`
  stays outside the repo.
- `APNS_KEY`, `APNS_KEY_ID` and `APNS_TEAM_ID` are in `.env` and on Heroku.
  Optional: `APNS_BUNDLE_ID` (default `io.campusclash.app`), `APNS_ENV=sandbox`
  to try sandbox first.

Tested 29 Dec (owner-reported): an Xcode build on the iPhone 16 Pro, against
campusclash.io, got **Send a test** and the tap opened `/standings`. Not yet
seen: a real game-day alert, or a TestFlight (production) token.

A phone with both the Home Screen version and the app gets every alert twice.
Tell the league to delete the Home Screen icon. **Turn off** is not the fix: it
removes every device.

## Two-stage toolchain (decided 28 Dec)

Start on the Intel Mac, then readjust in **March 2027**.

- **Now:** Xcode 26.6 (from https://developer.apple.com/download/all/) and
  **Capacitor 8** (needs Xcode 26+, Node 22+, iOS 15+).
- **March 2027:** move to Capacitor 9 + Xcode 27 before Apple's April 2027
  iOS 27 SDK rule, then retest. This needs an Apple silicon or cloud Mac (not yet
  chosen). A work Mac is available, but check the employer's rules first.
- **iPhone testing:** expect that Xcode 26.6 can't run directly on iOS 27.2.1
  (not verified). Test in the Simulator, and on the phone through TestFlight.
- Where the rest of this file says Capacitor 9 or Xcode 27, read it as the March
  target.

## The plan in one paragraph

Wrap the live site (campusclash.io) in a **Capacitor** shell and ship it to the
league through **TestFlight** first. About **6-8 working days** of build work,
**$99/year** total cost. A public App Store listing is optional later
(+1-2 weeks, mostly review rounds). The site is server-rendered EJS, so pointing
the shell at the live site avoids a rewrite. The two real jobs are **login** and
**push**; both need native code.

## Steps and time estimates

Steps 1-9 get the league on TestFlight. Steps 10-11 are only for the public App
Store. Waits are Apple's and are not guaranteed. Work times assume uninterrupted
sessions; usage limits can stretch the calendar time.

| # | Step | Work | Wait | Needs paid membership? |
| --- | --- | --- | --- | --- |
| 1 | Enroll in Apple Developer Program (individual) | 30 min | often 1-2 days | - |
| 2 | Install Xcode 26.6; add the iOS platform + simulator on first launch | 15 min | 1-2 h download | No |
| 3 | Capacitor 8 shell in a new `ios-app/` folder loading campusclash.io; run in Simulator | 2-3 h | | No |
| 4 | Login: system-browser sign-in + one-time code handoff (see below) | 1-2 days | | No (Simulator) |
| 5 | Native push: APNs registration in app, sender on the server | 1-2 days | | **Yes** |
| 6 | Privacy policy page + in-app account deletion | 4-6 h | | No |
| 7 | Polish: icon, splash, offline screen, safe areas, hide Betting page in the app | 4-6 h | | No |
| 8 | Test on a real iPhone: login, push, deep links | 2-3 h | | Yes for push |
| 9 | Archive + upload from Xcode; external TestFlight group; public link | 1-2 h | beta review of first build, ~1 day | **Yes** |
| 10 | App Store listing: screenshots, privacy labels, age rating, reviewer demo account | 3-4 h | | Yes |
| 11 | Submit for App Review; fix + resubmit if rejected | 1-3 h/round | often 1-3 days/round | Yes |

Steps 3, 4, 6 and 7 can start before enrollment is approved.

## Costs

| Item | Cost |
| --- | --- |
| Apple Developer Program | $99/year (lapse = app leaves store, TestFlight stops) |
| Xcode, Capacitor, APNs | $0 |
| Heroku, MongoDB Atlas, Auth0 | $0 extra (same backend). Confirm the Auth0 plan allows a Native app. |

Individual enrollment lists the personal legal name as seller. Showing "Campus
Clash" as seller would need a legal entity + free D-U-N-S number.

## Design decisions (and why)

### Shell
- Capacitor 9 (9.0.0 shipped 30 Nov 2026; 9.2.1 newest as of 22 Dec). Needs
  Node 24+, Xcode 27+, iOS 16+, Swift Package Manager by default.
- `server.url` = https://campusclash.io. Capacitor's docs say this "is not
  intended for use in production". It works, but it is the trade-off for not
  rewriting the EJS pages.
- Keep the shell in its own folder (`ios-app/`) so Heroku builds are untouched.
  Heroku stays on Node 20.x (`package.json` engines); the shell uses the build
  Mac's newer Node.

### Login (step 4)
Google's OAuth policy: a developer "must not direct a Google OAuth 2.0
authorization request to an embedded user-agent". The app's WKWebView is one,
so Google sign-in breaks inside the app.
1. Add an Auth0 **Native** application in both tenants (dev and prod).
2. Open Auth0 login in the system browser sheet with `@capacitor/browser`
   (Auth0's recommended Capacitor pattern).
3. Auth0 redirects to a custom URL scheme; `@capacitor/app` catches it.
4. Server swaps the result for a one-time code; the web view opens
   `/auth/handoff?code=...` to set the normal `express-openid-connect` session cookie.

Step 4 exists because the system browser sheet does not share cookies with the
app's WKWebView (Apple developer-forum answers, not Apple docs).

Login today: custom Auth0 login page (`auth/login.html`) with Apple, Google and
email/password; signup is invite-only. Sign in with Apple already satisfies
App Review guideline 4.8.

### Push (step 5)
Web Push does not work inside a WKWebView (Apple DTS engineer, forum thread
760767). Existing web push keeps working for Safari / Home Screen users.
1. Enable the Push Notifications capability; add the two AppDelegate hooks from
   the Capacitor push docs. No Firebase needed on iOS.
2. Store the APNs device token beside existing web-push subscriptions, tagged `apns`.
3. One .p8 APNs key from the developer portal (no expiry until revoked).
4. Send from `modules/push-notify.js` over HTTP/2; refresh the signed provider
   token no more than every 20 min and at least every 60 min.
5. Log APNs sends in `pushlogs` like web-push sends.

## App Review traps

Guidelines last updated 16 Oct 2026.

| Guideline | Issue for this app | Fix |
| --- | --- | --- |
| 4.2 Minimum functionality | A web view of the site is a "repackaged website" | Native push, native sign-in, offline screen, share sheet; explain in review notes. Not guaranteed. |
| 5.1.1(v) Account deletion | Invite links create accounts | Built in the profile modal (step 6) |
| 5.1.1(i) Privacy policy | Needs a public policy | `/privacy` built, linked from the profile modal; add the URL in App Store Connect |
| 2.1 Demo account | Invite-only signup | Reviewer account in a demo league with data |
| Age rating | Betting page (`views/betting.ejs`) shows sportsbook odds/wagers; gambling content rates 18+ | Hide `/betting` inside the iOS app; keep it on the web. Frequent contests alone rate 13+. |

## Apple requirements checklist

- [ ] Built with Xcode 26+ / iOS 26 SDK (required since 28 Apr 2026)
- [ ] Target iOS 13+ (required since 9 Sep 2026)
- [ ] **From April 2027:** iOS 27 SDK and target iOS 15+ (Apple's
      https://developer.apple.com/ios/submit/). Capacitor 9 + Xcode 27 meets both.
- [ ] Xcode 27 needs Apple silicon (M1+) and macOS 26.6+
- [ ] Age rating questions answered in App Store Connect
- [ ] Privacy policy URL in App Store Connect + link in the app
- [ ] Privacy nutrition labels (email, name, push token)
- [ ] In-app account deletion
- [ ] Reviewer demo account in review notes
- [ ] EU: DSA trader-status answer, or leave the EU out of the storefronts
- [ ] TestFlight: re-upload a build at least every 90 days
- [ ] Not yet assessed: Apple's 23 Dec 2026 "Age assurance frameworks and updates" news post

## Next actions

1. Step 8, real phone: login, push, deep links and camera work (owner-reported,
   29 Dec). The new icon
   shows on alerts after a phone restart (iOS had cached the placeholder). The
   splash is not yet reported.
2. Step 9: archive, upload and set up TestFlight.

## Sources (checked 8 and 28 Dec 2026)

- Apple Upcoming Requirements: https://developer.apple.com/news/upcoming-requirements/
- Apple iOS submission (April 2027 rule): https://developer.apple.com/ios/submit/
- App Review Guidelines: https://developer.apple.com/app-store/review/guidelines/
- TestFlight: https://developer.apple.com/help/app-store-connect/test-a-beta-version/testflight-overview/
- Enrollment and fees: https://developer.apple.com/support/enrollment/ and https://developer.apple.com/programs/enroll/
- Developer app enrollment: https://developer.apple.com/support/app-account/
- Age rating values: https://developer.apple.com/help/app-store-connect/reference/app-information/age-ratings-values-and-definitions/
- APNs token auth: https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns
- Web Push not in WKWebView: https://developer.apple.com/forums/thread/760767
- System browser vs WKWebView cookies: https://developer.apple.com/forums/thread/774380
- Capacitor: https://capacitorjs.com/docs/getting-started/environment-setup , https://capacitorjs.com/docs/config , https://capacitorjs.com/docs/apis/push-notifications , https://github.com/ionic-team/capacitor/releases
- Google OAuth policies: https://developers.google.com/identity/protocols/oauth2/policies
- Auth0 Capacitor quickstart: https://auth0.com/docs/quickstart/native/ionic-angular
- Xcode on the Mac App Store: https://apps.apple.com/us/app/xcode/id497799835
