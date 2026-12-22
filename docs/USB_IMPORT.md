# Importing photos from an SD card or USB drive

Plug in a camera card or a USB drive. The admin pages show one line: "SD card found (64 GB). Import new photos
into My Photos?" Nothing is opened or copied without a click. "Import…" looks at the card and says how many
photos and videos are new; a second click imports them, into `<folder>/<year>/<year-month>/` (the date in the
photo, else the file's date). The folder is chosen once: the admin's own Photos, or a shared folder.

## Rules

- The card is mounted read only (`ro,nosuid,nodev,noexec`, ext without journal replay). The privilege helper
  sets these options itself; the backend cannot choose others (`priv_policy.py`, `mount -r -t FS DEV DIR`).
- Only USB drives and SD cards. Never a disk with a part that is the system, a pool, Btrfs, swap, RAID, LVM,
  encrypted or mounted elsewhere. Filesystems: FAT, exFAT, NTFS, ext2/3/4, HFS+.
- Nothing on the card is changed or deleted. It is unmounted after looking and after importing.
- "New" means: no file with the same content anywhere below the chosen folder. Other folders are not searched.
- Nothing is overwritten; a different file with the same name gets "(2)".
- Symlinks and special files are skipped, hidden files too; names are cleaned.
- A pulled card, a full folder or "Stop" ends the run; what was imported stays.

Code: `backend/usb_import.py`, `backend/api_usb.py`, `frontend/usb-import.js`; tests
`backend/tests/test_usb_import.py`.

# Tailscale and Cloudflare Tunnel

Both are apps in the app store (`apps/catalog.json`), not system services. Neither is needed for remote
access: AlvaOS Link does that.

- Tailscale runs in userspace networking: no TUN device, no extra capability, no host network. By itself it
  shares nothing. To open the NAS over the tailnet, enter its address ending in `/32` at install and approve the
  route in the Tailscale admin console. "Sign in to Tailscale" on the app shows the sign-in link
  (`backend/api_tailscale.py`); the image restarts its login about every minute, so the link changes. An auth
  key works too. Either setting can only be changed by removing the app (with its data) and installing again.
- Cloudflare Tunnel needs a tunnel token; public hostnames are set up in Cloudflare's dashboard and should
  point at `http://<NAS address>:<app port>`, never at the admin pages.

Tokens and keys are stored with the app's settings (owner-only file) and are never sent back to a browser.
