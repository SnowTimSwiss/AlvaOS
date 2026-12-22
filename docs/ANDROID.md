# The Android app: building, signing, Google Play

The app lives in `android/` (see `android/README.md`). It connects with
the QR code of the Hub (Devices), shows the whole Hub with every
app the person has, and backs up photos (`docs/PHOTOS.md`). GitHub builds
it; nothing needs Android Studio.

- **An AlvaOS release** (the one you make for the NAS, e.g. `beta-v0.2.0`):
  the app is added to it, next to the ISO and the .deb: `alvaos-android.apk`
  to install by hand and, once the upload key is set up,
  `alvaos-android.aab` for Google Play. With Play set up (below) it also
  goes to Play's internal testing by itself. One release, OS and app.
- **Every pull request and every push to `main`** that touches `android/`:
  the tests run (every screen is opened) and the app is built. Nothing is kept
  or published, and no pictures of the screens are made.
- **Actions › Android app › Run workflow**: builds the app including the Link
  library and keeps the APK with the run for a day (Actions › the run ›
  Artifacts), to test between releases. Run it once by hand before a release.
  Tick **screens** to also get pictures of every screen: they are in the
  same zip (folder `screens/`, .jpg files). Without it there are none.
  With a track (internal, alpha, beta, production) it also uploads to that
  track on Google Play (the default is none).
  With a release tag in "Add the app to this existing release", the app is
  added to that release afterwards (for a release made before the app).

The app has the version of AlvaOS: the release's name, between releases the
`VERSION` file (`beta-v0.2.0`). The version code Google Play needs is
counted up by CI on its own (minutes since 2026); nobody needs to see it.

## How the app finds the NAS

All ways are asked at once: the address that worked last, the other addresses
of the QR code and AlvaOS Link (`Store.connect`, `core/.../photos/Connect.kt`).
The first that answers is used; while a better one is still being asked, it gets
half a second more, so at home the direct address wins over Link. A way that
does not answer therefore costs no waiting. The Hub page is only loaded from a
way that just answered, stays loaded while another app is in front, and is
asked for again when the phone changes networks. Before Link is used again
after a pause, its kept connection is checked and renewed if it is dead.

## The session and plain http at home

At home the app talks to the NAS over plain http. In a foreign network another
device may have that very address. So before the session goes to a plain http
address of a home network (or to a name that leads to one), the app asks the
address to prove that it is the NAS: it sends a random number, without cookie or
token, and only the NAS can answer with the key of this phone
(`backend/hub_proof.py`, `core/.../photos/NasProof.kt`). The answer also names
the address the NAS was asked at and the one it saw the phone at, and the NAS
only answers addresses of home networks. It is asked again on every new
network; until then the Hub page may not use the network. HTTPS and AlvaOS Link
need no such check. The key is handed out at pairing and sign-in; phones
connected earlier get it over Link or HTTPS the next time the app is open.

What remains:

- A phone without AlvaOS Link and without HTTPS that was connected before this
  check existed has no key: it behaves as before until it is connected again.
- Someone who is in the home network itself (or on the path to it) can read
  plain http anyway, with or without the check. Only HTTPS or Link helps there.
- Someone who can pass the question on to the real NAS *and* make the NAS see the
  phone's own address could still pass the check. Phones without Link also accept
  an answer naming another phone address (a VPN may change it), so for them
  passing on from another home network the NAS accepts is enough.
- A network change in the very moment of a request, and downloads already handed
  to Android's download manager, are not covered.
- A NAS that was set up anew has a new secret: sign out in the app and connect
  again.

## Calendar widget

Long press the home screen › Widgets › AlvaOS › Calendar. It lists the next
two weeks (events, repeating events, birthdays, open tasks with a date), from
every calendar the person can see (also ones hidden in the Hub's calendar).
It uses the app's sign-in and keeps the NAS's last answer on the phone, so it
shows offline; signing out empties it. It is renewed about once an hour, when
the app is left and when it is added (WorkManager; no background service).
A tap opens the calendar, **+** opens a new event.

It asks the Hub page for `window.HubApps.calendar.create(day)` and
`openEvent(id, day)`; with a NAS from before these, **+** presses the page's
Create button and tapping an event just opens the calendar.

**Settings › Customize the bar** opens the Hub's own window for it; the app's
bar at the bottom follows the order when the window closes.

## Music and audiobooks

The Hub's Media app plays on with the screen off, with a notification (previous, play/pause, next, close). See
[MEDIA.md](MEDIA.md).

## AlvaOS in the Files app

Once the phone is connected, the system's Files app (and every app that opens or saves a file: "Open from…", "Save to…") shows **AlvaOS – <NAS name>** in its side menu, with the shared folders of the person in it. Open and save files, make and rename folders, move and delete. It goes through the Hub (and AlvaOS Link away from home) with the phone's own session (`AlvaDocuments.kt`, a Storage Access Framework provider).

- Read-only shares cannot be changed; moving works inside one share.
- A file you open is kept on the phone for a while (up to 300 MB in all, the oldest go first), so it opens fast the next time; a file you save goes up when the app closes it, and an older one of the same name goes to the NAS's trash.
- The entry is gone when the phone is signed out, and in the demo.

## AlvaOS Link (away from home)

The app reaches the NAS from anywhere through AlvaOS Link (`docs/LINK.md`).
The native library comes from iroh-ffi v1.1.0, built in the CI step "Build
the Link library for Android" (cargo-ndk, NDK 27, four CPU types). The step
is best effort: if it fails, the app is built without it and says "not
available in this build" in the settings. A release should be checked for
that line on a phone.

## The demo, and "App access" in the Play Console

Google's review asks how to get into the parts of an app that need a sign-in. The app needs the person's own NAS,
which a reviewer cannot reach, so the app has a **demo**: on the first screen, "Try the demo" (on the screen after "Get started"). It opens the whole
app with sample files, photos (with the time slider), a calendar, contacts and a chat, with no NAS and no account.
Nothing is sent or saved; Settings has "Exit the demo".

How it works: the app carries a copy of the Hub's pages (`frontend/files-app`, copied into the app's assets by the
build) and `demo.js` answers what the NAS would answer, in the page only. The demo is also on in a browser with
`index.html#demo`. The native Backup and Settings tabs show a short explanation in the demo.

In the Play Console › App content › App access choose "All or some functionality is restricted" and add one
group of credentials with the name `Demo mode`, no username and password, and these instructions (English):

> The app connects to the user's own AlvaOS server, which a reviewer cannot reach. Tap "Try the demo" on the
> first screen to use the whole app with sample data. No account or server is needed.

## Once: the upload key (5 minutes)

Google Play needs every app signed with the same key. With Play App Signing,
Google keeps the real key; we only keep an *upload key*. If it is lost, Google
can replace it (Play Console › Setup › App signing), so it is not the end.

1. On your PC (Java is needed, e.g. from Android Studio or `apt install
   openjdk-17-jdk-headless`):

   ```sh
   keytool -genkeypair -v -keystore alvaos-upload.jks -alias upload \
     -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=AlvaOS"
   ```

   It asks for a password twice; use the same one for the key when asked.
   Keep `alvaos-upload.jks` and the password in your password manager. It
   never goes into the repository.

2. Make it one line of text:

   ```sh
   base64 -w0 alvaos-upload.jks > alvaos-upload.b64      # Linux
   base64 -i alvaos-upload.jks -o alvaos-upload.b64      # Mac
   ```

3. GitHub › the repository › Settings › Secrets and variables › Actions ›
   New repository secret, four times:

   | Name | Value |
   | --- | --- |
   | `ALVAOS_KEYSTORE_BASE64` | the content of `alvaos-upload.b64` |
   | `ALVAOS_KEYSTORE_PASSWORD` | the password |
   | `ALVAOS_KEY_ALIAS` | `upload` |
   | `ALVAOS_KEY_PASSWORD` | the password (the same) |

From then on every build is signed with this key and the `.aab` is made
too. A phone with the old debug APK must uninstall it
once (a different signature); after that every new APK installs over the
last one and keeps the sign-in.

## Once: the app in the Play Console

1. Play Console › Create app: name "AlvaOS", app, free.
2. **Package name** is `uk.timserver.alvaos` (the domain timserver.uk
   backwards; `applicationId` in `android/app/build.gradle.kts`, the code
   itself stays in `org.alvaos.app`). It can never change after the first
   upload.
3. Testing › Internal testing › Create new release: upload `alvaos-android.aab` from
   the newest AlvaOS release **by hand**. Google only accepts uploads
   through the API after the first one was made in the browser. Accept Play
   App Signing when asked. Add yourself as tester (a list of e-mails) and
   open the link it gives on the phone.
4. What Google asks before a release (App content):
   - **Privacy policy:** the link to `docs/PRIVACY.md` on GitHub (the
     repository must be public for that, or put the text on any web page).
   - **Data safety:** photos and videos, and the name used to sign in, are
     sent to the NAS the person chose, for the app's function, not shared
     with anyone, sent encrypted when the NAS uses HTTPS. Nothing goes to
     you or to anyone else. No ads, no analytics.
   - **Photo and video permissions** (`READ_MEDIA_IMAGES/VIDEO`): the core
     of the app is backing up the whole gallery; that is an allowed use.
     Explain it in one sentence.
   - **Foreground service** (data sync): "uploads the backup while it runs,
     with a notification"; Google may ask for a short video of the backup.
   - **Manage media** needs no form.
   - Content rating questionnaire, target audience (adults), no ads.
5. Store listing: short and full description, the icon in 512×512 and a few
   screenshots from the phone.

## Uploads through GitHub (after the first one)

1. Play Console › Setup › API access: link a Google Cloud project, create a
   **service account** as shown there, give it a JSON key (Google Cloud ›
   IAM › Service accounts › Keys › Add key › JSON).
2. Play Console › Users and permissions › Invite the service account's e-mail
   with "Release to testing tracks" (and "Release to production" if wanted)
   for this app.
3. GitHub secret `PLAY_SERVICE_ACCOUNT_JSON`: the whole JSON file.
4. From then on every AlvaOS release goes to internal testing by itself;
   Actions › Android app › Run workflow uploads to any track in between.
   While the app was never published on Play, use Run workflow with "As a
   draft" and press "Roll out" in the Play Console yourself.

## Release checklist

- `VERSION` says the version you want to show.
- TESTING.md 12b passes with the APK of the newest run.
- Make the AlvaOS release as always: the app is added to it and goes to
  Play's internal testing. Check it on a phone from Play, then promote it
  in the Play Console (internal › closed › production).

## Apps in the Hub's window, away from home

When the app reaches the Hub through Link (the local address `127.0.0.1:<port>`), the apps the admin lets open in the Hub's window get a port of their own on the phone, the same number as the NAS's proxy for them (`AppPorts` in `core/.../Link.kt`, started by `LinkService.syncApps` whenever the Hub page loads), carried through Link as `app:<port>`. At home the Hub's page reaches the NAS's proxy directly.
