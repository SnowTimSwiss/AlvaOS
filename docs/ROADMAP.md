# Roadmap

AlvaOS is a calm NAS OS for storage, apps and offsite backup: extremely simple by
default, powerful when needed, light enough for old hardware.

This is a plan, not a promise. What is finished is in [BACKLOG.md](BACKLOG.md); how to
check it on a real machine is in [TESTING.md](TESTING.md).

- [x] Done and checked in automated tests
- [~] Done, but still needs a run on real hardware or a real phone
- [ ] Not done yet

Current version: **v1.0.0-rc2** (release candidate; 1.0 comes after the checks on real hardware)

---

## Before 1.0

- [~] Everything in "Before 1.0: on real hardware" at the top of [TESTING.md](TESTING.md); its "must" lines block the release
- [~] Starting from either system disk, boot menu, going back, the faster installer ([BOOT.md](BOOT.md))

No new features before 1.0, only fixes.

## 1.0.x: calm after the release

Small updates, whenever something is ready. What people report comes first.

- [ ] Fixes from the first reports, among them the Hub sign-in loop if it shows again
- [ ] More hardening behind the scenes
- [ ] "Forgot the password?": reset the admin password at the NAS itself
- [ ] A button to replace a dead system disk
- [ ] Docker images out of the system restore points, so these stay small

## 1.1: friends

- [ ] Trusted NAS, first step: send files to a person on a friend's NAS, who accepts or declines ([TRUSTED_NAS.md](TRUSTED_NAS.md))
- [ ] Share links for people without the app, done differently from the old Remote access
- [ ] Passkeys switched on, after a security review and tests on real devices ([PASSKEYS.md](PASSKEYS.md))

## 1.2: a second NAS that takes over

- [ ] Standby NAS: follows the first one, takes over with one click ([STANDBY.md](STANDBY.md))
- [ ] Trusted NAS, second step: shared folders with a friend's NAS

## 1.3: phones and every day

- [ ] File sync and notifications in the Android app
- [ ] iPhone app (on AlvaOS Link)
- [ ] Reminders from the NAS itself (for people without a synced phone)
- [ ] The NAS's calendars read-only in Google Calendar
- [ ] Playlists in Media; better video thumbnails and playback

## Later, in no order

- [ ] Shared calendars with a friend's NAS
- [ ] Sync that works away from home for other apps than ours
- [ ] Desktop: calendar and contacts set up in the system by itself where possible
- [ ] Signed Windows installer (needs a code signing certificate)
- [ ] A health overview before the disks step of the setup
- [ ] More ready images for virtual machines
- [ ] Stable Diffusion (or ComfyUI) in the catalog; making pictures in Chat
- [ ] Token limits and a cost line for paid AI services
- [ ] "May do everything" assistant mode (not recommended, clearly marked)
- [ ] arm64, if AlvaOS ever ships for ARM

---

## Not planned, on purpose

- **Third-party plugins inside the Hub.** Their code would run with the Hub's rights and could read everyone's files. Other people's apps stay isolated Docker apps.
- **Faces, maps and a full photo manager.** Immich does this well and is in the app catalog.
- **Automatic failover between two NAS.** Two machines cannot tell a dead neighbour from a broken cable, and then both write. A warm standby with a button is the plan instead.
- **Accounts, clouds and telemetry of our own.** AlvaOS Link needs no account; the default relays only pass on encrypted packets.

---

## Always

**Security**
- Every new privileged command gets a policy rule and tests.
- Everything that ends up in a config file or a command is validated.
- A short security review for every change to `priv_policy.py`, sign-in or AlvaOS Link.
- Regular dependency updates.

**Lightweight**
- Runs well on 2 GB RAM and old CPUs. No framework, no build step for the web UI.
- Background work runs at low priority. Idle CPU, memory and disk wake-ups are measured.

**Simple**
- Every page answers "is it fine, and what do I do next?" in plain words first; details are one click away.
- Plain words instead of technical terms; every warning links to where it is fixed.
- Works on a phone; checked in a browser at desktop and phone width; keyboard and contrast checked.

**How we build**
- Python for everything close to the NAS; Kotlin and Swift for phone apps; standard protocols first (CalDAV, CardDAV, WebDAV).
- Tests for every change. AI tools are allowed, a human reads and tests every line (see [CONTRIBUTING.md](CONTRIBUTING.md)).
