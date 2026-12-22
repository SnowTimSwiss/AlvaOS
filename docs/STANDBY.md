# Standby: a second NAS that can take over

Design, not built. The owner's second NAS follows the first and is no NAS of its own; if the first
one dies, one click makes it take over: address, people, shares, apps.

**It is not a buddy.** A buddy is someone else's NAS and only sees encrypted blocks
(`BUDDY_BACKUP.md`). A standby holds everything in the clear, including the Link key and password
hashes. Only for a second machine of your own, ideally at home or somewhere you control.

## What exists, what is missing

Exists:
- Pairing and an encrypted path between two NAS, without router settings (`link_daemon.py`).
- Btrfs send/receive of only the changes, on a schedule with a retry
  (`buddy_vault.py`, `buddy_backup_manager.py`; shortest interval 15 min).
- Moving the identity to new hardware: the recovery kit carries the buddy identity, the Link key
  and the buddy list (`buddy_backup_manager.py`).
- The NAS's configuration in the buddy backup: accounts, shares, settings, apps list, Link key,
  paired phones, sealed, with a restore on a new install (step 0, see `BUDDY_BACKUP.md`).

Missing:
- Accounts are made with `useradd` without a fixed number (`api_auth.py`, the helper allows only
  that form, `priv_policy.py`). Files carry numbers, so a standby should create the same ones.
  Restoring from a buddy makes them in the old order and applies the folders' group rights again,
  which is enough for access, not for identical owners.
- Network-drive (Samba) passwords do not travel: each is set once again.
- App data folders, custom compose files, VMs and pool layout are not copied.
- A standby role, a takeover, a guard for the old NAS, and a way back.

## What is copied

Plain read-only snapshots, sent over Link into real folders on the standby's pool (no vault, no
image file). The standby needs a pool mounted under the same name and enough space.

| What | How often | At most lost |
|---|---|---|
| Every shared and personal folder (each is its own subvolume) | every 15 min | 15 min plus an unfinished transfer |
| Config bundle: accounts with numbers and password hashes (also Samba's), shares, pools, Hub settings, links, grants, sessions, Link key and peer list, certificates, apps state and compose files, buddy identity and keys | after each change, else every 15 min | the last change |
| App folders (`<pool>/apps/<id>`, separate subvolumes, `app_store.py:886`; a snapshot of the pool does not include them, so each is listed) | every 15 min | 15 min; see below |
| App images | pulled on the standby ahead of time | nothing |
| Not copied in v1: VMs, Docker named volumes (system disk), thumbnail caches, restore-point history | | |

- **Apps.** A snapshot of a running database is like pulling the plug: usually recovers, not
  guaranteed. Option per app "stop briefly while copying" (nightly). The page lists apps that keep
  data outside their folder as "not covered".
- **Encryption.** Link encrypts the way there. On the standby nothing extra: it must use the keys
  unattended, so sealing them would be theatre. Whoever owns or steals the box has everything.
  Disk encryption of the standby is the only real protection.
- **Damage is copied too** (deletion, ransomware). The standby keeps older snapshots
  (same retention idea as the vault). It does not replace a backup.

## Takeover (always a person, never automatic)

On the standby's own page at home, admin sign-in (the admin password came with the bundle):

1. It shows: "Last heard from *NAS*: 3 h ago. Files as of 14:15." A warning if the old one was
   heard in the last 10 minutes.
2. "Is the old NAS switched off or unplugged?" Typed confirmation.
3. It keeps the received snapshots untouched, makes writable copies, creates accounts, writes
   shares and Hub settings, takes over the Link key (phones, computers and buddies keep working
   without pairing), starts apps, and raises the **takeover number** (1, 2, 3 ...).
4. A report: what runs, what does not (an app image that could not be pulled, say).

LAN: the computer's mapped drives and `http://<name>` follow only if the standby takes the old name
(offered, default on). A fixed IP address does not move.

## Split brain: the old NAS comes back

Two machines with one Link key and two copies of the data is the real danger. Link would reach
whichever; both would send to the buddies, where a new connection from the same owner replaces the
other. Without a third party it **cannot be excluded**, only made unlikely:

- The standby keeps **its own key too** and, after a takeover, answers on it "I took over,
  number N". (Link runs one endpoint today, so this is new code.) On the same network it also
  announces itself.
- A primary with standby mode on asks **before** it starts Link, shares, Hub, apps, VMs and buddy
  sends, and every minute while running.
  - "Taken over": it stops for good, keeps its data read only, and shows one page: "The standby
    took over on Tuesday."
  - "Not taken over": it starts.
  - No answer: **it holds back** Link and writing, and shows "Start anyway" on the local page, with
    the question in plain words. A notification says so.
- The price: standby broken or unplugged plus a power cut means one click at home before the NAS
  serves again, and nothing from away until then. Turning standby mode off removes the check.
- What remains: someone clicks "Start anyway" wrongly, or both are cut off from each other while
  the primary keeps running and someone takes over anyway. Then both have changes; see below.

## Going back

"Give it back to the old NAS" on the standby (or to a replacement, via the same pairing):

1. The old one keeps what only it had (changes after the last copy) as a snapshot named
   "Only on the old NAS". Never merged, never deleted by itself.
2. The new one sends its changes back from the last common snapshot (full send if none).
3. A short pause: services stop, last difference, the Link key and number move back, the standby
   is standby again.

Or keep the new one as the NAS and set the old one up as its standby (same steps, no move back).

## Rehearsal without risk

"Try a takeover": writable copies of the latest snapshots in a separate folder, checks that every
file of the config reads, accounts can be created (names and numbers free), folders are there, app
images are present; then throws the copies away. Nothing is shared, no Link key is used, no app
starts, the primary is not touched. It proves the data is there, not that every app comes up.

## Steps, effort, risk

| Step | Content | Size |
|---|---|---|
| 0 | Done except: fixed account numbers, Samba passwords. Config bundle in the buddy backup, phones included, restore on a new install. Not yet tried on two real machines | done |
| 1 | Standby v1: pairing as standby, folders and bundle every 15 min, rehearsal, takeover, guard. No apps, no VMs; return is manual (new pairing the other way) | large |
| 2 | Apps | medium |
| 3 | Guided way back | large |

Step 0 is the base of everything else: it is a "cold standby".
Risks: accounts and rights applied wrongly (high; needs two-machine tests), split brain (high,
reduced as above), half-finished transfers at takeover (use only complete snapshots), the guard
keeping a healthy NAS offline (medium).

## Before v1

- Try step 0 on two real machines: send, wipe, recovery kit, folders, settings, phone signs in.

## Recommendation

**Standby after v1.** It moves identity, access rights and data at once, its failure mode is two
diverging NAS, and it needs tests on two real machines. v1 has the cold version: restore from a
buddy.
