# Admin terminal and assistant command proposals

This was the design for the terminal work (see `BACKLOG.md`); both parts are
built now. Where the build differs from the first design, it says so below
(notably: the administrator terminal does start a root shell, see below).

**Built:** Settings › Terminal (`backend/admin_terminal.py`,
`frontend/settings-terminal.js`, xterm.js vendored in `frontend/vendor/xterm`):
a one-time ticket from `POST /api/v1/system/terminal` (admins), a WebSocket
door on 8086 (HTTPS 9446) that checks the page's origin and the ticket, then
one `bash --login` as `alvaos` in a PTY with a plain environment (or, as administrator, `su --login root`). At most 3
at once; it ends after 30 minutes without typing, when the browser goes
away, and within 20 seconds of the admin's sign-in ending
(`auth_manager.admin_signed_in`); the whole process group is ended. Frames
from the browser are at most 64 KB; nothing is logged.

The assistant's catalog is `ai_assistant.COMMANDS` (the `run_command` tool):
df, free, uptime, ps, lsblk, findmnt, ip, ss, systemctl --failed / status of
a listed service, timedatectl, getent, ping. **Difference from the design:**
these read-only diagnostics run without a click, like the read-only
endpoints the assistant already reads; the chat shows exactly which
commands ran ("Ran: `df -h`"). Changes stay proposals the person confirms:
`restart_service` (smbd, NFS, Docker, AlvaOS Hub) through
`POST /api/v1/system/services/restart` and the helper.

## Admin terminal

Settings › Command line offers two shells, both a real shell in a PTY in the
browser (xterm.js), both through `backend/admin_terminal.py` on its own port
(8086, HTTPS 9446):

- **As `alvaos`** (the service account the web pages run as; same rights as
  SSH for that account). What needs root goes through the privilege helper as
  everywhere else.
- **As administrator (root)**. This is a real root shell, and it is the only
  place where one exists. The design:
  1. The admin types the admin password again (and a fresh 2FA code when two-step
     sign-in is on). `POST /api/v1/system/terminal/admin` checks both with the
     sign-in limits (`_confirm_admin`: same per-address limit and same 2FA lockout
     as signing in). A stolen session token is not enough, the password is needed.
     A 2FA code works once (also across sign-in and password change).
  2. The backend makes a one-time ticket (60 seconds, tied to that sign-in, kept
     in memory with the password it was made with, at most 50 at a time). It is
     forgotten when it is used, expires, the admin signs out, or the password is
     changed.
  3. The browser opens a WebSocket with the ticket. The door checks the page's
     origin (host must equal origin host) and the ticket, that the sign-in is
     still an admin's, and at most 3 shells at once.
  4. The backend starts the system's own `/bin/su --login root` in a PTY, with a
     plain environment and `LC_ALL=C.UTF-8` (so the prompt is not translated), and
     types the password **once**: only after su's prompt (a short last line ending
     in a colon, in any language) was seen **and** the terminal's echo is really
     off. Otherwise nothing is typed and the terminal does not start. su's own
     output before the answer is not shown. PAM decides, as for anyone typing `su`.
  5. No sudo rule, no helper command, no extra power for the backend: the root
     password **is** the admin password. Changing it in Settings sets root's
     (chpasswd), Samba's and the stored hash together, one change at a time, and
     puts things back if a later step fails.
- A password is typed as it is only when a terminal can carry it: no control
  characters, at most 128 characters (a terminal line holds 4095 bytes; Ctrl-C and
  friends would act as keys). The rules are the same when it is set.

Ends: a root shell closes after 10 minutes without typing (a normal one after 30),
when the browser goes away, within 5 seconds (20 for the normal one) after the
admin's sign-in ends (signed out, expired, or ended by a password change on
another session), and on a wrong password. The whole process group is ended; for
root only `su` can be signalled by this account, and su passes SIGTERM on to the
root shell and kills it after two seconds.

Limits, plainly:
- Anyone holding the admin password (and 2FA device) has root: that is the point.
  The terminal does not weaken it, but it is one more place the password travels.
- The password is in the backend's memory until the ticket is used or expires, and
  Python cannot wipe a string: it is not written anywhere, not in the process list,
  logs, job texts, error replies or the shell's environment, but a memory dump of
  the backend could contain it.
- Things root starts in the background (`nohup`, `systemd-run`) survive the
  terminal. That is what root means.
- If the backend is stopped or killed, the shells lose their terminal (hang-up);
  a root shell is not signalled by name.
- Over plain HTTP the password and the terminal are readable on the network: use
  "HTTPS only" (Settings) outside a trusted home network.
- Never persist terminal input or output in logs; nothing is.

## Assistant proposals

- Keep assistant diagnostics on the existing fixed, read-only endpoint list.
- Add a separate small catalog of named diagnostic and repair actions. Each
  entry has a fixed executable, fixed arguments or validated parameters,
  timeout, and a plain-language description. No free-form shell strings.
- The model may select a catalog entry and fill validated parameters. The UI
  displays the complete action and its effect; it runs only after an explicit
  click. Run it through the same backend and privilege policy used by the
  corresponding Settings or Storage control.
- Start with read-only diagnostics and a few reversible, well-understood
  repairs. Exclude file deletion, arbitrary package installation, and changes
  that expose the NAS to the network. Do not add a "run anything" mode.
- Record the selected action, who confirmed it, outcome and a short sanitized
  result in the existing audit/notification path; never record secrets.

## Release checks

Before release, verify administrator and non-administrator access, session
expiry, websocket origin rejection, disconnect cleanup, output limits, and
that neither the terminal nor assistant action catalog can bypass
`priv_policy.py`. A hardware check should include a slow NAS and a phone-sized
browser view.
