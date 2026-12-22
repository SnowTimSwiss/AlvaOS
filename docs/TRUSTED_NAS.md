# Trusted NAS: sharing with a friend's NAS

Design, not built. Two households, each with its own AlvaOS, link their NAS. People on one can send
files to people on the other, later share folders and calendars, always through their **own** Hub.

It is not a federation like Matrix: no server names, no directory, no rooms, only direct pairs.

## Pairing

- The admin of one NAS makes a friend code (once, 20 minutes); the other admin enters it. Both
  then see the other NAS's name and a short check word derived from both keys, and confirm.
- The path exists: Link lets a stranger do exactly one thing, `pair`
  (`link_daemon.py:419`), rate limited, today `op: device` and `op: buddy` (`:450`). Add `op: friend`.
- **Do not reuse the buddy code.** It contains the NAS's buddy secret
  (`buddy_backup_manager.py:1536`), which opens the buddy API. A friend code carries the Link
  address and a one-time code, nothing else.
- Link gets a third peer kind with **one** service: `ALLOWED` (`link_daemon.py:61`) gains
  `'friend': {'friend'}`, pointing at a new small listener that knows only the friend API. Never
  `hub` or `dav`: a friend must not even see the sign-in page.
- One key has one kind today (`add_peer`, `:182`), and `set_buddies` (`:197`) rewrites the buddies.
  Someone who is buddy and friend needs a list of roles. Do this first, with tests.

## Who is who

- A person is `anna@Meier NAS`. Only the **NAS** is proven (by its key). Which person on it did
  something is that NAS's claim; its admin can act as any of them. The page says so at pairing.
- The name of the other NAS is what I call it, not what it calls itself.
- People are invisible until they turn on "People on trusted NAS can send me things". The other
  side sees only those names. Admin adds and removes NAS; each person decides for themselves.

## What the other NAS may do

Nothing by default except: ask who can receive, and put an **offer** in front of such a person.
Everything else exists only because a person here shared that one thing with that one person, and
the listener checks it on every request.

## Sending a file (first version)

1. Anna picks files in Files, "Send to ... ben@Meier NAS".
2. Ben's NAS gets an offer only: from, names, size. Nothing is stored yet.
3. Ben accepts or declines. On accept, **his NAS fetches** (in pieces, resumes after a break) into
   "Received" in his personal folder, written as Ben through the helper, so his space limit counts.
4. Anna sees "Delivered", "Declined" or "Waiting".

- Anna's NAS reads the files as Anna, only those listed, only for that offer. If a file changed
  since the offer, that file fails with a plain message (no silent other content).
- Offline: the offer is retried; it and the files stay where they are. Expires after 14 days.
- Limits: a few open offers per NAS, the size shown before accepting and never exceeded, free
  space checked, names checked as for upload links (`files_server.py:2566`), no overwriting, no
  previews or unpacking before Ben opens a file himself. Decline once, or "no more from this person".

## Later: folders and calendars

- A shared folder for `ben@Meier NAS` is a grant like the Hub's person-to-person ones
  (`files_server.py:247`, `:265`) with a remote principal: read first, write later.
- Ben browses it in his Hub; his NAS asks Anna's and shows the result. His browser never talks to
  Anna's NAS. Remote names and content are shown as data, never as page or script of Ben's Hub.
- Calendars are already one file per place (`hub_calendar.py:149`, `hub_data.py:68`): a remote
  calendar would be read, and changed, through Anna's NAS. It is shown offline from a marked,
  last known copy. Phone sync of remote calendars (CalDAV) comes after that.
- Remote folders are not offered over SMB or WebDAV, and are not in Ben's backup.

## A malicious or compromised partner

| It can | It cannot |
|---|---|
| Send unwanted offers, with lying names | Store anything before someone accepts |
| Read what is shared with any of its people, and keep copies | See other files, people who did not opt in, or other friends |
| Act as any of its people | Sign in to the Hub, SMB, WebDAV or the admin pages |
| Change or destroy what is shared to it for writing, also encrypt it | Run anything here |
| Send malware that someone accepts and opens | |
| See when this NAS is online and, on a direct connection, its IP address | |
| Attack the friend listener itself (bugs) | |

Writable shares need restore points on, and the dialog says so. The listener is the new attack
surface: its own module, small, size limits on every request, each refusal tested. Note that all
services connect from the peer's own loopback address (`link_daemon.py`, `_stream`), so the
listener knows which NAS asks, as the backup code does (`api_backup.py:23`).

## Revoking

- Unsharing a thing: immediate on the next request. Accepted files are copies and stay with Ben.
- Removing a NAS: takes its key off the list; new requests are refused per stream
  (`link_daemon.py:345`). Also close the open connection so a running transfer ends
  (`remove_peer`, `:190`, does not). Grants and pending offers are deleted. Either side alone can
  do it; the other is told when reachable.
- Offline friend: its shares show "not reachable"; nothing is queued for writing.

## Exists and missing

Exists: Link, the pair request, per-peer addresses, person-to-person grants, resumable upload
pieces and limits for public links, reading and writing as a person through the helper.
Missing: the friend role and listener, friend codes, opt-in, offers, fetching, the Hub pages, and
remote principals for grants.

## Effort and risk

| Step | Size | Risk |
|---|---|---|
| 1. Pair friends, send files with accept | medium to large | medium: first door to another household |
| 2. Read-only shared folders | medium | medium |
| 3. Writable folders, shared calendars | large | high: rights, conflicts, offline |

Both NAS need a version with the same protocol; version it from the start (`alvaos/friend/1`).
Test with two machines: refusals, a changed file, a full disk, removal during a transfer.

## Recommendation

**After v1.** The idea fits AlvaOS well (Link already does the hard part, `link_daemon.py:419`), but
it is the first feature that lets someone outside the household put something in front of its
people. That deserves its own release and review. The cost of waiting: a friend far away still
gets files another way (share links only work for someone who can reach the Hub), and calendars
stay household-only. Start with step 1 only and see whether people use it before building folders.
