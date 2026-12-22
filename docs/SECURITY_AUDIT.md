# Security audit before 1.0

A defensive review of the admin backend, the Hub, the privilege helper, the
apps' rules, imports and previews, Buddy Backup, sharing, updates, sign-in and
the phone and computer apps. It was done in a test environment with temporary
folders, not on a NAS. Passkeys are switched off in 1.0 and were only checked
to refuse.

## Fixed

Privilege helper
- It installs no Debian package other than a signed AlvaOS update.
- Apps may use folders on the storage pools and below `/mnt`, `/media` and
  `/srv`, nowhere else.
- Samba, NFS and package source files are checked against narrower rules.
- `getent` reads only users and groups.
- Pools are mounted without setuid programs and devices, and restore points are
  only received onto a pool or an open buddy vault.
- File operations follow no link on the way to a folder.

Sign-in and pairing
- A buddy can only pair while the admin's pairing window is open, once, and
  cannot replace another buddy's key.
- Signing in to the Hub with one's own account gives no new tries at someone
  else's password, and the admin's second factor has a lockout there too.

Assistant, media and phone
- Commands of the Assistant cannot raise their rights (no `sudo`).
- A damaged Ogg file can no longer keep the Hub busy for minutes.
- A PostScript file named like a picture is not drawn.
- The Android app accepts only shared content, no `file://` addresses.

## What behaves differently on an existing NAS

- Your own app (compose file) that uses a folder such as `/var/...`,
  `/opt/...`, `/tmp/...` or `/home/...` keeps running and can be stopped and
  removed. Changing, updating or installing it again is refused with the folder
  named. Move the folder to a pool first.
- A restore point of a folder that is not on a storage pool can no longer be
  brought back to that place.
- A folder reached through a link inside a shared folder is not opened by the
  Hub.
- The Updates page installs only signed AlvaOS packages from a USB stick; other
  packages are no longer offered.
- Pools that are already mounted get the new mount options at the next restart.

## Known and accepted

- Everyone who administers the NAS administers all of it: the admin terminal,
  app settings and updates are as powerful as `root`.
- Assistant commands run as the `alvaos` service account. They cannot use
  `sudo`, but they can read what AlvaOS itself keeps. Read each command before
  you allow it.
- An update can be taken back to an older signed AlvaOS version.
- Installed apps are trusted software. Install only what you trust.
- A buddy stores your encrypted copies. It can withhold them or offer an older
  one; it cannot read or forge them. Opening a buddy vault relies on the Linux
  kernel reading a disk the other side provides.
- Plain `http` in the home network can be read by others in that network. Use
  HTTPS or AlvaOS Link. See `docs/ANDROID.md` for the limits of the check the
  apps make before they send their session.

## Not checked

A real NAS, real Samba and NFS clients, the Android app built and running, and
known weaknesses in the Rust and Android libraries.
