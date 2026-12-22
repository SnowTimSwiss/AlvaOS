# AlvaOS

[Contributing](docs/CONTRIBUTING.md) · [AI disclosure](AI_DISCLOSURE.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [License: GPLv3](LICENSE)

**AlvaOS** turns an old PC into a calm home NAS: storage for the household, apps, and an offsite copy at a friend's. Simple by default, powerful when needed. It is a **release candidate**: the newest work has not been tried on real hardware yet (see [Project status](#project-status)).

**For whom:** families and people who want their files and photos at home without becoming a system administrator, and who have a spare PC.

![The dashboard of the admin page](docs/images/dashboard.png)

![The calendar in the Hub, with events over several days](docs/images/hub-calendar.png)

*Screenshots with sample data.*

## What you need

* A 64-bit PC (amd64; no ARM). 2 GB RAM is enough to start; apps, Office and virtual machines need more.
* A small system disk (16 GB or more), one or more data disks. Two of a kind let AlvaOS keep a second copy.
* A wired home network. A screen and keyboard only for installing.
* For Buddy Backup: a second AlvaOS at a friend's or family member's.

## How to try it

1. Use a spare PC or a virtual machine. **The installer erases the disks you choose.**
2. Get the ISO from the [releases](../../releases) and write it to a USB stick.
3. Install, then open `http://alvaos.local:8080` (or the address on the screen) and follow the setup.

[docs/TESTING.md](docs/TESTING.md) walks through everything. The interface is in English.

---

## What sets it apart

### AlvaOS Link: your NAS from anywhere

Phones, computers and a second NAS reach your NAS from anywhere, also behind a strict router or a mobile network. No port forwarding, no VPN to set up, no account with us. Every paired device is proven by its own key, the connection is end-to-end encrypted, direct where possible and otherwise through a public relay of the [iroh](https://www.iroh.computer) project, which only passes on encrypted packets. On by default, one switch to turn it off.

### Buddy Backup: a copy that survives a fire

An encrypted, incremental copy of your shared folders on a friend's or family member's AlvaOS, sent by itself on your schedule. They cannot read it. Accounts and settings go with it: a fresh install gets them back with your recovery kit and backup password.

### The Hub: what the household uses every day

One address and one sign-in per person, in the browser, the Android app and the desktop app. You choose which apps each person sees.

* **Files**: shared folders, search by name and inside documents, links with expiry and download limit, activity, trash, previous versions, ZIP, WebDAV, and an optional Office editor (EuroOffice).
* **Photos**: backup from the phone, albums, favourites, a timeline.
* **Media**: music, audiobooks and videos from your own folders; books and videos go on where you left them.
* **Calendar and Contacts**: family and shared calendars and address books, CalDAV/CardDAV.
* **Chat**: a simple page in front of a local or cloud model you set up.

---

## And the NAS underneath

* **Storage**: Btrfs pools that grow disk by disk, shared folders (SMB, NFS), people with space limits, restore points, disk health and monitoring. Import from SD cards and USB drives.
* **System disk**: can be mirrored; a boot menu can go back to before the last update.
* **Apps**: Docker with a one-click catalog (Jellyfin, Immich, Tailscale, Cloudflare Tunnel and more), graphics cards for apps and VMs.
* **Virtual machines**: QEMU/KVM with the screen in the browser, snapshots.
* **Android app**: the Hub, photo backup, your folders in the Files app, a calendar widget, music with the screen off.
* **Desktop app** (Windows, Linux): the NAS from anywhere, sync folders, files on demand. Not code-signed yet.
* **Assistant** (optional, your own AI service): answers questions about the NAS; changes only after you confirm.
* Debian underneath, signed updates, no telemetry.

## What it does not do

* No automatic failover and no standby NAS yet.
* No face recognition or photo maps (install Immich for that), no converting films on the fly (install Jellyfin), no playlists.
* No iPhone app: iPhones use the browser and CalDAV/CardDAV.
* No passkeys in 1.0: built, but switched off until reviewed.
* Share links are not reachable from the internet through Link; only paired devices get in from outside.
* No "forgot the admin password" yet. Write it down.

---

## Project goals

* Stability over features
* Simplicity over complexity
* Easy backups and restore
* Fully self-hosted, no telemetry
* Lightweight and easily manageable

---

## Architecture

* **Base OS:** Debian (minimal), amd64
* **Storage:** Btrfs
* **Containers:** Docker and Docker Compose
* **Backend:** Python (Flask); the web UI never runs system commands itself, everything goes through a versioned API and a narrow privileged helper
* **Frontend:** vanilla HTML, CSS and JS
* **Away from home:** AlvaOS Link (iroh)

More in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/STRUCTURE.md](docs/STRUCTURE.md).

---

## Documentation

| | |
|---|---|
| [docs/HUB.md](docs/HUB.md) | The Hub and its apps |
| [docs/LINK.md](docs/LINK.md) | AlvaOS Link: how phones and buddies reach the NAS |
| [docs/BUDDY_BACKUP.md](docs/BUDDY_BACKUP.md) | Buddy Backup |
| [docs/ANDROID.md](docs/ANDROID.md) | The Android app: building, signing, Google Play |
| [docs/DESKTOP.md](docs/DESKTOP.md) | The desktop app: what it does, packages, building |
| [docs/PRIVACY.md](docs/PRIVACY.md) | What leaves your NAS and what does not |
| [docs/TESTING.md](docs/TESTING.md) | Step-by-step checks for a real installation |
| [docs/ROADMAP.md](docs/ROADMAP.md) / [docs/BACKLOG.md](docs/BACKLOG.md) | What is next / what was done |
| [docs/RELEASE.md](docs/RELEASE.md) | How a release is made |
| [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md) | How to help, and our rules on AI-assisted code |
| [AI_DISCLOSURE.md](AI_DISCLOSURE.md) | How AI tools are used in the project |
| [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) | Community rules and reporting |

---

## License

AlvaOS is licensed under the **GPLv3**. You are free to use, modify and distribute it, including commercially. Third-party components are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

---

## Project status

Version 1.0.0 release candidate. APIs, formats and behaviour may still change. Test on a spare machine and keep another copy of anything that matters.

Automated tests and virtual machines cover a lot, real hardware does not yet. **Treat as new and untested**: starting from the second system disk and the boot menu's going back, restoring a whole NAS from a buddy, import from SD/USB, Media, the Office editor, the new desktop app and the newest Android changes. The Windows sync folder and network drive have never run on a real Windows; macOS builds are untried. The checklist at the top of [docs/TESTING.md](docs/TESTING.md) shows what is still open.

---

## Contributing

Contributions, ideas and feedback are welcome: open an issue or a pull request. Read [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md) first; it also says how we treat AI tools (short version: allowed, but a human understands, reads and tests every line).

---

## Philosophy

AlvaOS exists to make self-hosting calm, reliable, and human.

No dashboards full of fear.
No unnecessary complexity.
Just storage that works.
