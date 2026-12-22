# Buddy Backup Specification

Core NAS-to-NAS backup system for AlvaOS. Peer-to-peer, encrypted, and incremental.

## Overview & Philosophy
**Buddy Backup** allows two AlvaOS instances to back up to each other over the internet.
- **Simple**: Pair via short code; no manual key management.
- **Secure**: end-to-end encrypted in transit (AlvaOS Link), LUKS at rest on the buddy; keys stay with the owner.
- **No router work**: it connects from anywhere, with no port forwarding on either side and no account (AlvaOS Link).
- **Efficient**: One full transfer, then only changes, forever.
- **Replaces a lost NAS**: the shared folders you send, plus your accounts and settings (see below).
  It is not a copy of the whole system: AlvaOS is installed again from the ISO.

## Backup Scope
| Included | Not included |
|---|---|
| The shared folders chosen for a buddy, with their history | AlvaOS itself (install it again) and the pool layout (create the pools again) |
| Accounts and the admin sign-in (password hashes, two-step secret, passkeys) | Network-drive passwords (set each person's password once again) |
| Shared folders and who may open them, grants and links, Hub settings, shared calendars and albums, media folders and positions | Docker images and volumes, virtual machines |
| Which apps were installed, with their ports and folders | App data in `<pool>/apps/<app>` and the compose file of a custom app |
| AlvaOS Link key, paired phones and computers (with the key they recognise the NAS by at home), the NAS's certificate authority | Name of the NAS, network, time zone, remote access (SSH), UPS settings |
| Backup, AI, alert, buddy, disk power and SD-card import settings, vault keys | Thumbnails, logs, temporary files |

Calendars, contacts and chats live inside people's folders: they come back with the folder, if
that folder is sent. Nothing is sent on schedule unless at least one folder is chosen for the buddy.

## Settings travel with every backup
System-disk paths are never backup sources, so every send (scheduled or "Send now") also writes one
**config bundle** into the vault (`buddy_config.py`, `buddy_restore.py`), folder `alvaos-config/`,
one small subvolume per copy. It holds password hashes and keys, so:

- it is sealed (AES-256-GCM, key derived from the vault key) before it leaves the backend: only
  ciphertext touches a disk, and it sits inside the encrypted vault besides. The buddy cannot read
  it, and cannot make one that AlvaOS accepts;
- the buddy does hold the vault key sealed with your backup password, so a weak password is the
  weak point: they could try passwords offline;
- copies are thinned like snapshots, and the newest 30 are always kept;
- if it cannot be written, the send counts as "partial" and says the settings were not saved.

## Architecture
- **Daemon**: `alvaos-buddy-backup.service` manages pairing and sync.
- **Link**: AlvaOS Link (`link_daemon.py`, see `docs/LINK.md`) connects the two NAS directly or through a relay that only passes on encrypted packets. Before AlvaOS 0.3 this was an own WireGuard tunnel with a forwarded port.
- **Engine**: Btrfs send/receive into an encrypted vault on the buddy (see below).

## Network and trust
- **All buddy traffic after pairing goes through AlvaOS Link**: the vault (NBD), listing,
  deletion, health probes. Link gives every buddy an address of its own on this NAS's loopback
  network (`127.95.x.y`, stored as the peer's `tunnel_ip`) and carries what is sent there, end to end
  encrypted, to that buddy. The backup code connects to `127.95.x.y:10809` (the vault) and
  `127.95.x.y:18080` (the buddy's API) as if the buddy were next door.
- A buddy is identified by its **Link key** (iroh: a public key; connecting needs the matching
  private key). A buddy request is accepted only if it carries this NAS's buddy secret **and**
  arrives from the address Link gave that buddy: on the receiving side Link connects to the
  backend and the vault server *from the buddy's own address*, and only for keys on its list, so one
  buddy cannot read, delete or overwrite another buddy's snapshots.
- **Pairing** goes through Link too. The code carries the NAS's Link address (64 hex digits), a name
  and the buddy secret. The NAS that enters a code allows the other in, then sends its own code
  through Link to the other NAS's `pair` service, the one thing Link lets a stranger do. Link
  hands it to the backend (`/api/v1/backup/pairing/accept`) together with the secret from the
  code, so nobody can register as a buddy without it.
- **Ports**: none. Neither side needs a port forwarded, a public address or a domain. Both need
  AlvaOS Link on (Settings › AlvaOS Link) and AlvaOS 0.3 or newer.
- Buddies paired before 0.3 (WireGuard) show "Pair again". Their old backups stay on them; pairing
  again with the same node id gives access to them again.
- Link is told the buddies at startup and after every change; the vault server listens on the
  loopback network only.

## Vaults: encrypted replication
Each NAS keeps one **vault** on each of its buddies: an image file on the
buddy's incoming pool, as large as the space the buddy grants (sparse, so it
only uses what is written). Replication then works like ZFS replication in
TrueNAS, and the buddy only ever sees encrypted blocks:

```
Owner NAS                                   Buddy NAS
btrfs send -p <common> <new>                 NBD server (backend, loopback, via Link only)
  | btrfs receive /run/alvaos-vault/<v>/…       ↑ only this owner's image
Btrfs  ─ LUKS2 (key only here) ─ /dev/nbdN ══ AlvaOS Link ══ <owner>/vault.img
```

1. The owner asks the buddy to create (or grow) its image
   (`POST /api/v1/backup/buddy/peer/vault`).
2. As root, the privilege helper attaches the image over NBD (port 10809 on
   the buddy's tunnel address), unlocks it with LUKS2 and mounts the Btrfs
   filesystem inside at `/run/alvaos-vault/<vault>` (`backend/vault_ops.py`).
   Only two fixed operations exist, `vault-open` and `vault-close`; the key is
   passed on stdin, and `create` formats only a device without a LUKS header.
3. Each source lives in its own folder in the vault. The first sync sends a
   full snapshot; every later one sends only the changes since the newest
   snapshot both sides still have (`btrfs send -p`). That snapshot stays on
   the owner as a hidden `.alvaos-buddy-…` subvolume.
4. The vault is unmounted, locked and detached after every operation.

**Never a full resend:** every received snapshot is a complete subvolume that
shares unchanged blocks with the others. Any of them can be deleted without
affecting the rest, and the next sync only needs the newest one. If that one
is gone (or a delta fails), the sync falls back to a full send on its own.

**Retention** (per buddy, in the buddy's policy card): the newest snapshot of
each of the last *N* days, weeks and months is kept (defaults 14 / 8 / 12),
plus always the newest. If the vault still has less than 15 % free space,
the oldest remaining snapshots go first. Deleted blocks are handed back to the
buddy (TRIM becomes holes in the image file).

**The buddy's side:** its NBD server answers only on its tunnel address and
only opens the image of the buddy whose tunnel address is asking. A new
connection from the same owner replaces a stale one. Writes stop with "no
space" before the buddy's own pool drops below 2 GiB or 2 % free. Removing a
buddy also removes its vault.

### Keys
- A random 256-bit **vault key** unlocks the LUKS volume. The owner keeps it in
  `/var/lib/alvaos/buddy_vault_keys.json` (0600) for unattended syncs.
- The same key is stored on the buddy **sealed** (`ALVAVKEY1`, AES-256-GCM)
  with a key derived from the **encryption password** (scrypt, salt and
  parameters in the blob). It is written to the buddy before the vault is
  formatted, so a vault can never exist whose key is lost.
- A **replacement NAS** unlocks the vault with the encryption password once
  (Restore… asks for it). After a password change the blob
  is re-sealed at the next sync.
- Losing the encryption password *and* the old NAS means nobody can read the
  vault, the buddy included.
- Buddy backups are always encrypted; without an encryption password there is
  no vault. The web UI calls it the **backup password** and asks for it when the first buddy is
  set up. Whether restoring on this NAS also asks for it is a separate switch.

### Trade-offs
- Btrfs over the internet is chattier than one stream: large files transfer
  well, very many small changes over a high-latency link are slower. The first
  sync transfers everything, so doing it on the LAN before the buddy moves
  away saves a lot of time.
- A dropped connection mid-sync is like a power cut for the vault's
  filesystem: Btrfs stays consistent and the next sync starts over.
- LUKS without dm-integrity does not authenticate blocks. The buddy cannot
  read or meaningfully change data, but could write garbage; Btrfs checksums
  detect that on the next read.

### Old stream-format snapshots
Snapshots stored before vaults existed (one encrypted stream file per
snapshot, `ALVAENC1`/`ALVAENC2`) stay listed and restorable until they are
deleted. The restore decrypts chunk by chunk into `btrfs receive` and only
passes on the end of the stream once everything checked out.

## Workflow

### 1. Pairing
One NAS makes a code, the other one enters it (see *Network and trust*).

### 2. Backup & Sync
- **Schedule**: per buddy (hourly to every week, preferred time).
- **What is sent**: the chosen folders (see *Vaults*: a full snapshot once, then only changes) and
  the config bundle.

### 3. Recovery kit (do this once, and again after pairing changes)
Buddies store snapshots under the node id of the NAS that sent them, and they recognise that NAS by
its AlvaOS Link key and buddy secret. A reinstalled NAS has neither, so on its own it would look
like a stranger.

**Backup > At a friend's > Recovery kit > Download** saves a small text file with this NAS's buddy
identity (node id, buddy secret, Link key) and its buddy list, sealed with a password (scrypt +
AES-256-GCM). Keep it off the NAS. The card shows when the kit is outdated because buddies were
added or removed since. Phones are not in the kit: they are in the config bundle, which is current.

### 4. After losing the NAS
Switch the old NAS off for good: two NAS with one identity get in each other's way. Both restore
steps ask for this.

1. Install AlvaOS, finish setup, create pools **with the same names** as before.
2. **Backup > At a friend's > Use a recovery kit**: load the kit, enter its password. The new NAS
   takes over the old identity; the buddies are reached without pairing again.
3. **Restore...**: pick each folder and the point in time. The first time, "Check again" asks for the
   backup password to open the vault.
4. **Restore... > NAS settings and accounts**: enter the backup password, pick a date, look at what
   is in it, restore. Folders restored in step 3 are shared again with the same rights; for folders
   that are not there yet, run this step again later.
5. Then: sign in with the old admin password, set each person's password once again for network
   drives, restart the NAS. Phones and computers with the app are let in as before (you can leave
   them out; away from home they find it through AlvaOS Link); a password changed afterwards signs them out as always. Apps whose data folder
   survived are listed again but not running: save their settings under Apps. Others are installed
   again. Browsers sign in anew.

Restoring replaces accounts and settings; on a NAS that already has people or shared folders it
asks first. Bundle files are never used as paths: only a fixed set of files is written, shared
folders are checked like new ones, and a damaged bundle or one from a newer AlvaOS is refused.

### Copies of AlvaOS itself
AlvaOS up to 0.3 could send its system disk. Putting it back changed nothing (the NAS starts the
subvolume `@` by name), so sending and restoring it were removed. Copies already on a buddy stay
there untouched.

### What is tested
`backend/tests/test_buddy_restore.py` runs old NAS to fresh NAS with two state folders: bundle
content and sealing, restore, phones signing in, wrong password, damaged, newer and manipulated
bundles. The vault itself, mkdir, copy and subvolume commands are simulated there (each checked
against the privilege policy). Not yet tried: two real machines, a real vault over Link, a real
phone, Samba and apps after a restore.

## When the dashboard says "Protected"
Only when every buddy that has folders to get received them successfully in the last send, and
recently: within two schedule rounds (at least two days), or within a week for "Send now" only.
Without a buddy, local restore points show as "On this NAS". A buddy without a backup password
(paired before AlvaOS asked for one) is named on the dashboard and the Backup page; the first copy
is sent as soon as the password is chosen.

A recent copy on a USB (backup) disk is a second copy too: the card says "Copied to USB
disk" when the last copy to it worked and is at most a week old (the rule for a buddy sent
to by hand), and "USB copy is old" after that. A buddy whose copy is missing, failing or out
of date is shown instead, and so is "Protected".

## Web UI
- **Pairing**: Quick access to code generation or entry.
- **Monitoring**: Health status, last sync, next scheduled run, and transfer speed.
- **Management**: Easy configuration of retention, schedule, and restore points.

## Extensions (Future)
- Multi-buddy support

**Philosophy**: Offsite backup should be as effortless as pairing a device.

