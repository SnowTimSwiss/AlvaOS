# AlvaOS for computers (Windows, Linux, macOS)

An icon in the tray that keeps the computer connected to the NAS through **AlvaOS Link**: from anywhere, end to end encrypted, with no router settings and no account (docs/LINK.md). The NAS then has addresses on the computer, for the app's window, the browser and every other program.

## What it does

When it is set up, the app asks once what to use (everything can be changed later under Settings):

| Building block | What it is |
|---|---|
| **Your NAS from anywhere** | Always there. The NAS has addresses on this computer: `http://127.0.0.1:18090` for the Hub (and CalDAV, CardDAV), `http://127.0.0.1:18091` for Files over WebDAV. Every connection to them goes through Link to the NAS: directly on the home network or through the routers, else through a relay that only passes on encrypted packets. |
| **The Hub in a window** | Files, Photos, Calendar, Contacts, Chat, one click from the tray, signed in, in a window of their own (see below). |
| **Files as a drive** | The shares of the person in the file manager (Linux: GNOME Files and every app using GIO; macOS: Finder; Windows: a network drive in Explorer, see below). |
| **A sync folder** | Chosen folders of the NAS kept on this computer (by default in `~/AlvaOS/<share>/<folder>`), also offline. See below. |
| **Start with the computer** | Quietly, in the tray (the same autostart entry as before; in the Flatpak the desktop is asked). |

The tray shows how the computer reaches the NAS ("Connected to cygnus · direct · 12 ms", "through a relay", "cannot be reached") and has: Show AlvaOS (the small window), Open the Hub apps, Open in the browser, Sync now, Open the sync folder, Show Files as a drive, the switch **Connected to the NAS**, Quit. A click on the icon shows the small window (on Linux most desktops too; some open the menu, with Show AlvaOS on top). The window has the status, Open AlvaOS, Open in the browser, Open the drive and the sync folders; **Settings** opens a dialog.

The **Hub window** is the computer's own browser showing the Hub as an app (no tabs, no address bar): Edge or Chrome on Windows; Chrome, Chromium, Edge or Brave on Linux and macOS. Without one of these (and in the Flatpak, which cannot start them) the Hub opens in the default browser. Downloads, links to other places and the sign-in are the browser's.

Starting AlvaOS from the launcher (search, start menu, a shortcut) opens the Hub apps' window: right away if the app is already running in the tray, else once it has connected (the small window if the NAS cannot be reached). Starting with the computer stays quiet, in the tray.

**Open in the browser** signs the browser in by itself: the app asks the NAS for a code that works once, for a minute (`POST /api/devices/handoff`), and opens `http://127.0.0.1:18090/?handoff=<code>`; the Hub page trades it for a browser session of the same person (`POST /api/handoff`). The Hub's window does the same. The app's own session never reaches a page. Bookmarks keep working: the ports stay the same.

Apps that open in the Hub's window (docs/HUB.md) get a port of their own on this computer too, the same number as on the NAS (`127.0.0.1:28096` for an app on 8096): the app asks the Hub which apps those are (each minute, with its connection check) and carries every connection through Link as `app:<port>`. A port that is taken here is left out; the app then opens in a new tab.

Calendar and contacts programs (Thunderbird, GNOME Calendar, macOS Calendar) use the Hub's address `http://127.0.0.1:18090/` with the person's name and password, as at home.

## Connecting a computer

In the Hub: **Devices › Connect a computer**. It shows a link (`alvaos://pair?c=…&l=…`) to copy and paste into the app, and the code with the address for typing. A computer has no camera, so there is no QR code to scan. Like a phone, it pairs through Link (the `pair` service): at home and away, and the NAS learns its key at once. With Link off on the NAS, it pairs at home over HTTP and stays at home only. **Name and password** work too (at home, with the NAS's address).

Every computer shows under Devices (with a screen icon, Windows/Linux/macOS) and can be signed out there. The app notices it: when the NAS refuses it twice in a row (20 s apart, so a NAS restarting does not count), it forgets its session and asks to be connected again. **Sign out** in the app signs it out on the NAS too.

## What is kept on the computer

- `settings.json` in the app's folder (Windows `%APPDATA%\AlvaOS`, Linux `~/.config/AlvaOS`, macOS `~/Library/Application Support/AlvaOS`): the NAS's name and Link address, the person, the ports, the building blocks.
- The session of this computer and its Link key: in the system's key store (Windows Credential Manager, macOS Keychain, the Secret Service on Linux). Only where there is none (or with `ALVAOS_DESKTOP_DIR`), in `secrets.json` that only the user can read.
- `ipc.json` and `instance.lock` in the same folder: how the window finds the background app, readable only by the user.

Signing out removes the session; the Link key stays (it is this computer's; the NAS forgets it when the device is removed there).

## Files as a drive

WebDAV through the computer's own address of the NAS (`dav` service of Link → port 8091 of the NAS). The computer signs in with its own session token as the password (the NAS accepts a device's token there, only as its own person; signing the device out ends it), so the person's password is not stored.

- **Linux:** `gio mount dav://<person>@127.0.0.1:18091/` (needs gvfs, as on GNOME). In GNOME Files under Other Locations.
- **macOS:** Finder's `mount volume`.
- **Windows:** a network drive (`net use Z:`, the first free letter from Z down). Windows' WebDAV client only signs in over HTTPS with a certificate it trusts, so the app answers HTTPS on `https://127.0.0.1:18092` (handing every connection on to the plain Files address) with a certificate of its own, made for `127.0.0.1` and `localhost` only and not allowed to sign anything (`core/src/tls.rs`). The first time, Windows asks "Do you want to install this certificate?": Yes trusts that one certificate for this user (`certutil -user -addstore Root`); the key stays in the app's folder, readable only by this user. Windows opens files through WebDAV up to 50 MB (a setting of its WebClient service); bigger files are for the sync folder. If mounting fails with "network name not found", the WebClient service is off: start it in Services.

## The sync folder (0.6)

Chosen at setup (after "What do you want on this computer?") or later under **Sync folders › Add a folder**: a share, or a folder in it, kept in a folder of this computer. Changes go both ways.

- **Rounds:** every minute, and a few seconds after a change here (the folder is watched). The NAS gives its whole tree in one answer (`GET /api/sync/tree`); files go through WebDAV (port 18091 here), with the file's date kept on the NAS (`X-OC-Mtime`).
- **Three-way:** each folder remembers how both sides were after its last round (`sync/<id>.json` in the app's folder), so it knows what changed where.
- **Nothing gets lost:** changed on both sides → both kept (`name (conflict <computer> <date>).ext`); replaced or deleted on the NAS → into the share's trash; deleted on the NAS → into this computer's trash. Many deletions at once (20 or more, over half the files) wait for a yes ("Delete them too" / "Bring them back"). A missing local folder (unplugged disk) changes nothing.
- **Read-only shares** only come down.
- **Don't sync:** under a folder's "…" button: names (`*.mov`, `node_modules`) in any folder, or paths from the folder's top (`Videos/`). What is left out is not sent, not fetched and not deleted on either side; what was synced before is just forgotten and stays where it is.
- **What is going on:** the row shows the file and how far the round is (3 of 12) with a bar; the "…" window lists what happened lately (sent, received, deleted, kept twice) and the conflict copies that are still there.
- **Network hiccups:** a file is tried three times (after 2 and 8 seconds) when the NAS is busy or the connection drops; a stalled connection ends after 90 seconds without data.
- The tray shows the state ("Up to date", "Syncing…") and has **Sync now** and **Open the sync folder**; the settings page can pause it. Signing out stops syncing; the files stay.

Tested in memory and against the real Hub, WebDAV and helper (`scripts/dev/sync_against_nas.py`). Not tested yet: Windows and macOS.

## Files on demand (Linux)

When adding a sync folder, **Only download what you open** shows the whole folder of the NAS on this computer at once, but holds only what was opened. It is a folder of its own (a FUSE mount through `fusermount3`, package `fuse3`, which the .deb and .rpm depend on; no root, no kernel module of ours): the folder must be empty, and it shows the NAS's files until the app quits or the sync folder is removed.

- **Open** a file: it is fetched and kept (a file over 64 MB that is not kept here is read in pieces where it is, so a film starts at once). **Save**: the file goes back to the NAS when the program closes it, and an older file of that name goes to the share's trash. **Make, rename, move, delete** work as in any folder and happen on the NAS (delete: into its trash).
- **Always keep on this computer** (the folder's "…" window): patterns like Don't sync (`Documents/`, `*.pdf`); those files are fetched ahead and stay, also without a connection. **Free up space** frees every other copy at once; the oldest copies also go by themselves when the folder holds more than 5 GB.
- What was saved but could not go up yet (no connection) stays marked in the cache, also after a restart, and is sent in the next round. The NAS's folder is looked at again every minute.
- A share you may only read cannot be changed. The Flatpak cannot mount (its sandbox has no FUSE); its sync folders are in `~/AlvaOS` or chosen in the system's folder dialog.

### Windows: the same through Explorer's own cloud folders

On Windows a new sync folder is **always** files on demand (there is no switch): it is a cloud folder like OneDrive's (Windows' Cloud Files API, `core/src/cloudfiles.rs`). Every file of the share shows up at once with a cloud icon; opening one makes Windows ask the app, which fetches it (a big file piece by piece, so a film starts at once). Explorer's own menu does the rest: **Always keep on this device**, **Free up space**. The folder must be empty when it is added.

- **Delete, rename, move** a file or folder: done on the NAS first (delete: into its trash). **New and changed files** are found each round (every minute) and sent; they become placeholders in step with the NAS. A file changed here and on the NAS keeps both (`name (conflict …)`). What changed on the NAS comes in as placeholders; what was deleted there is deleted here when nobody changed it here.
- Removing the sync folder in the app ends the cloud folder: what was downloaded stays, files that were not downloaded are gone from it (they are still on the NAS).
- A file deleted while the app was not running comes back at the next round (Windows only tells the app while it runs).
- Sync folders made before this (0.6.0, copies of everything) keep working as before. `ALVAOS_CLASSIC_SYNC=1` in the environment brings the old kind of sync folder back for new ones, if the cloud files do not work on a computer.
- **Files as a drive** (the network drive) stays as it was, for a quick look at everything without a sync folder.

## Without AlvaOS Link: the NAS proves itself at home

With Link off on the NAS the computer talks plain `http://` to its home address, and in another network another device may have that very address. So before a connection goes there, the app asks the address to sign a random number, without cookie or token, with a key only the NAS and this computer have (`backend/hub_proof.py`, `core/src/nas_proof.rs`, the same as on Android, docs/ANDROID.md). Nothing else is sent until the answer is right: not the Hub, not WebDAV, not the apps' ports. An answer counts for 10 seconds while the computer keeps its address. With Link there is nothing to check.

The key is handed out at pairing and sign-in. What remains: a computer paired before this check (and without Link) has no key and behaves as before until it signs out and connects again; a network change within those 10 seconds to one giving the same address; whoever is in the home network itself can read plain http anyway; and someone who can pass the question on to the real NAS would pass, because (for computers behind a VPN) the address the NAS saw is not compared. A NAS set up anew has a new secret: sign out and connect again.

## Building

The app is in `desktop/`: a Rust workspace with `core` (no window: pairing link, Link client with iroh 1.x, the local proxy, settings and key store, the drive, sync, the Hub calls) and `app` (the program `alvaos`, drawn with egui: no web view).

The program runs as two processes. The **background app** (`alvaos`, `alvaos --hidden`) has the tray icon, the connection and the sync folders and draws nothing. The **window** (`alvaos --window`) is started when something is to be seen and ends when it is closed, so it costs no memory while closed. They talk over a loopback connection; `ipc.json` holds the port and a key both sides must prove (`app/src/ipc.rs`). Starting `alvaos` again only tells the running one.

```sh
# Linux: sudo apt install libdbus-1-dev pkg-config   (to run: libxkbcommon-x11-0 and a graphics driver)
cd desktop
cargo test                          # the core also against the real Link daemon, with: pip install iroh==1.1.0
cargo run -p alvaos-desktop         # the app (debug)
./app/package/linux.sh 1.0.0        # .deb, .rpm, .AppImage into out/ (needs cargo-deb, cargo-generate-rpm)
```

Linux and Windows draw with OpenGL and DirectX (Windows also without a graphics driver, through DirectX's software renderer). `ALVAOS_THEME=light` or `dark` fixes the look; else it follows the system.

`.github/workflows/desktop.yml` tests and builds on every change; an AlvaOS release (or a run by hand with a release tag) builds the packages and adds them to the release:

| System | Files | Made with |
|---|---|---|
| Windows | `AlvaOS_<v>_x64_en-US.msi`, `AlvaOS_<v>_x64-setup.exe` | WiX 3 (`app/package/installer.wxs`), NSIS (`installer.nsi`) |
| macOS (Apple silicon and Intel) | `AlvaOS_<v>_universal.dmg` | `macos.sh` |
| Linux | `AlvaOS_<v>_amd64.deb`, `AlvaOS-<v>-1.x86_64.rpm`, `AlvaOS_<v>_amd64.AppImage`, `AlvaOS.flatpak` | `linux.sh`; the Flatpak from the `.deb` (`desktop/flatpak/`, GNOME 48 runtime) |

**Licences:** every package carries `LICENCES.txt` (all crates and the fonts of egui, with their texts; also Settings › Licences). After `Cargo.lock` changed: `python3 app/package/licences.py`; `cargo test` fails until then.

**Updating from the earlier app** (0.8 and before): install the new package over it, the same way. The settings, the sign-in, the Link key, the sync folders and the autostart entry stay. The `.deb`/`.rpm` package is still `alva-os`, the `.msi` keeps its upgrade code, the setup `.exe` installs into the same folder; the installers close the running app. On Linux an app still running from before the update is ended when the new one starts. The app does not update itself and never did.

**Not signed yet:** Windows shows a SmartScreen warning ("More info › Run anyway"), macOS asks to open it from System Settings › Privacy & Security. Signing needs a Windows code signing certificate and an Apple Developer account (notarising); both are for later.

**Limits of egui** (the toolkit): screen readers work through AccessKit (NVDA, Orca), but less completely than in a web page; text in right-to-left and some Indic scripts is laid out simply.

Tests against a NAS on the same machine: `ALVAOS_LINK_HINTS=<addresses of the daemon>` makes the app use Link without relays, on the loopback network only; `ALVAOS_DESKTOP_DIR=<folder>` keeps everything there instead of the key store.

## What it sends, and where

To the NAS, through Link: what the person does in the Hub, the computer's name, its system (Windows, Linux, macOS) and the app's version (for Devices). The relays of the iroh project (only when no direct connection is possible) see encrypted packets and which two keys talk. Nothing goes to the makers of AlvaOS; no analytics, no crash reports.
