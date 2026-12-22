# Testing AlvaOS by hand

A walk through everything a person would do with a new NAS, in the order
they would do it. Each step says what should happen. Write down what does
not, with the step number; that is all a bug report needs.

The automatic tests (`pytest`, the browser checks) cannot do some of this:
they have no real disks, no Btrfs, no WireGuard and no router. Those steps
are marked **(only on a real machine)**.

## Before 1.0: on real hardware

The list for the last round before 1.0, in the order to work through it. Tick
a line when the thing described after the arrow happened; otherwise write down
what happened instead. **[must]** lines block the release, because data or
access could be lost or the NAS could not be used. All other lines are nice to
have: if one fails, say so in the release notes. The numbered sections further
down have the longer walk-throughs.

Automated tests and virtual machines have covered much of this. None of the
lines below counts as tried on real hardware until it is ticked.

### 1. First: where data or access could be lost

Before you start, keep a second copy of everything on the NAS that matters.

- [ ] **[must]** Update the existing NAS to the new version (Updates, or the package from a USB stick) -> it comes back after a restart; sign-in, pools, folders, people, apps and the buddy are as before; `/var/log/alvaos/boot.log` shows no failure and `systemctl --failed` is empty.
- [ ] **[must]** Mirrored system disks: shut down, unplug the second disk, start -> the NAS comes up (after about 30 seconds more), the web page and shares work, the dashboard says the pool is degraded. Shut down, plug the disk back in, start -> the warning goes away after the repair.
- [ ] **[must]** The same with only the first disk unplugged (never start each disk alone one after the other without the repair in between: that can damage the mirror) -> the same result.
- [ ] **[must]** After an update, restart and choose "Go back to before the last update" in the boot menu -> the version from before runs; files on the data pools are unchanged. Then update again.
- [ ] **[must]** Buddy restore to a second, fresh NAS (a spare PC or a VM) with pools of the **same names**: recovery kit, backup password, folders, then "NAS settings and accounts". Keep the old NAS switched off meanwhile -> files open and are identical, people and folder rights are right, the old admin password works, a paired phone signs in.
- [ ] **[must]** Import from a real camera card -> nothing is copied before the second click, the new photos land in the chosen folder by year and month, the card's content is unchanged, importing again finds nothing new.

### 2. A new installation

- [ ] **[must]** Install from the ISO on a PC with UEFI, onto two system disks -> no errors, the NAS starts from disk and the setup page opens at the address on the screen.
- [ ] **[must]** First setup with real data disks -> only the disks you confirmed are erased; pool, name, folder and person are there.
- [ ] Note how long the installation took, and whether the progress bar kept moving.
- [ ] Install once on a BIOS (legacy) PC -> it starts.
- [ ] The boot menu -> says "AlvaOS", waits 3 seconds, is readable on your screen.
- [ ] Open `name.local:8080` from a computer and a phone -> the page opens.
- [ ] Monitoring, after half an hour -> processor, memory, network, disks and temperature show plausible curves.
- [ ] Let hard disks sleep (Settings), wait, open Storage -> the disks show as asleep and stay asleep (listen).
- [ ] Settings dialogs with tabs or steps on a small laptop screen -> they keep their size while you move through them and everything is reachable.
- [ ] Pull a data disk from a mirror -> "Missing disk" with "Replace" preselecting it.
- [ ] A really failing disk, if you have one -> the health alert and the read/write error alert arrive.
- [ ] Restart and Shut down from the account menu -> their own screen, then the page comes back.
- [ ] Terminal as administrator, and one command proposed by the assistant (switch it on first) -> nothing runs before "Run"; the command shown is the one that runs.
- [ ] Virtual machine, graphics card, UPS, Office: sections 8b, 12, 11b, 12zzi.

### 3. The NAS that was updated

- [ ] Updates › Settings -> Debian updates (all, not only security) are on unless you had saved another choice before; the NAS does not restart by itself.
- [ ] A full "Back up now" to the buddy and to a USB disk -> both succeed; the dashboard says "Protected" only after the buddy copy.
- [ ] A buddy that had no backup password -> the dashboard names it and asks; after choosing one the first copy goes out.
- [ ] Users -> each card shows the space used against the limit; going over the limit stops the copy (section 5).
- [ ] Sign in to the admin page and the Hub -> no passkey button anywhere (switched off in 1.0).
- [ ] Sign in repeatedly on the Hub -> no sign-in loop. If one appears, note the message.
- [ ] Add the Tailscale app and sign in, and a Cloudflare Tunnel with a real token -> the NAS or the app is reachable as described; the token is not shown again.

### 4. Phone, at home and away

- [ ] **[must]** Install the release APK, connect with the QR code from Users -> the Hub opens at home and, with Wi-Fi off, over mobile data. Settings does not say "not available in this build".
- [ ] Switch between Wi-Fi and mobile data with the app open -> it carries on without a long wait and stays signed in.
- [ ] Photo backup and video playback, also rotating full screen -> no crash.
- [ ] Music or an audiobook with the screen off for an hour, at home and away -> it keeps playing, the next track starts, headset buttons work, pulling headphones pauses, battery saver does not stop it.
- [ ] Leave the Wi-Fi while listening -> after a short gap it goes on at the same place.
- [ ] Calendar widget -> shows the coming events, still shows them offline, "+" opens a new event.
- [ ] Calendar in the Hub by touch -> hold to move or stretch an event, drag over several days; a shared calendar appears for the other person and over CalDAV.
- [ ] The phone's Files app (section 12z).
- [ ] An iPhone or iPad in the browser and with CalDAV/CardDAV -> Hub usable, calendar and contacts sync.

### 5. Computer

- [ ] Windows: install the desktop app (unsigned: "More info › Run anyway"), connect -> tray icon, the Hub window opens signed in, works from a phone hotspot.
- [ ] Windows sync folder and network drive (sections 12yb, 12y) -> as written there. **Use a test folder:** this has never run on a real Windows.
- [ ] Linux: the same with the `.deb` or Flatpak, a normal sync folder and one with "Only download what you open" (sections 12v, 12w, 12ya).
- [ ] Update a computer that has the old app (0.8) -> sign-in and sync folders stay; no file is deleted on either side.
- [ ] macOS, only if someone has one: it starts and connects. It has not been tried.

### 6. A second NAS as buddy

- [ ] **[must]** Pair two NAS in different networks, send -> the copy succeeds without any router setting; the next day it was sent by itself.
- [ ] Pull the network in the middle of a send -> an error in plain words, and the next send succeeds.
- [ ] Restore one older version of one file -> it is the older one.

### 7. USB things

- [ ] USB backup disk: set up, "Safely remove", plug in again -> it copies again and the copy can be restored from (section 6).
- [ ] Pull an SD card during an import -> a plain message; what was imported stays.
- [ ] USB drive with NTFS or exFAT -> offered for import. A system or pool disk is never offered.
- [ ] Offline update from a USB stick -> installs; a package without a valid signature is refused.
- [ ] A UPS on USB, if you have one (section 11b).

## 0. Get an installer

- GitHub › Actions › **Build AlvaOS Installer** › the newest run for the
  branch › **Artifacts** › `alvaos-installer-…` (a zip with the ISO and
  `checksums.txt`). Or "Run workflow" on the branch you want to test.
- A virtual machine is easiest (virt-manager, VirtualBox, Proxmox, UTM):
  - 2 CPUs, 2–4 GB RAM, UEFI (also try BIOS once).
  - Disk 1: 16 GB (the system).
  - Disks 2 and 3: 20 GB each (data, mirrored).
  - Disk 4: 20 GB, added **later** while running (plays the USB backup disk).
- Real hardware: an old PC with one small SSD and two data disks, and a USB
  stick or USB disk for the backup disk.

## 1. Install

1. Boot the ISO. The installer starts by itself on the first console.
2. Choose the system disk. It must not offer to install onto a disk that
   already has data without a clear warning. The progress bar keeps moving
   and names what it does (downloading, installing).
3. The last screen says what to open (`http://alvaos.local:8080`). After the
   reboot the console shows the address, like `http://192.168.1.50:8080`,
   and `alvaos.local:8080` works too. **(only on a real machine)**

Expected: no errors on the console; the address opens the setup page.

## 2. First setup (browser)

1. Welcome › Continue.
2. Name and password: a name like `alva-test`, a password of 8+ characters
   (Caps Lock on: a warning shows).
3. Disks: disks 2 and 3 are offered (not the system disk). Both are ticked;
   "Safe" (a copy on two disks) is chosen. A disk with old data says so.
   Continue.
   - Also try once with no free disk: "Look again" must look again, not
     complain about devices.
4. "A shared folder?" › Yes: keep "Files", "Just me", your name (e.g.
   `anna`), keep the daily restore point on. Continue. Also try "Not now".
5. Almost done: name, storage and folder are listed. "Erase 2 disks and
   finish" stays grey until "I understand…" is ticked. Nothing on the disks
   changed before this button.
6. Done: the addresses by name and by IP, Windows and Mac paths with Copy.

Expected: the dashboard shows "Getting started" with the steps done ticked,
storage healthy, one shared folder.

## 3. Shared folders over the network

1. Windows: `\\alva-test\Files` (or the address), sign in as `anna`.
   Mac: Finder › Go › Connect to Server › `smb://alva-test/Files`.
2. Copy a few files and a folder in, rename one, delete one.
3. AlvaOS Files (step 4) › Trash: the deleted file is there and can be put
   back.

## 4. AlvaOS Hub and Files (in the browser)

1. Hub page › turn on AlvaOS Hub › open it (port 8090). The app bar shows
   Files, Photos and Calendar (Chat after it is turned on). On the Hub page, Photos › "Settings": "Only some people",
   switch someone off: they no longer see Photos; turn Files off for them: they
   see "No apps for you yet", and WebDAV refuses them.
2. Sign in as `anna`. Upload photos (also a big file, > 1 GB, and stop
   and resume it), make a folder, move and copy, download a ZIP.
   Select: draw a rectangle with the mouse from an empty spot over a few
   files (Ctrl or Shift adds to the selection); the bar on top shows them
   and nothing below it moves. Click beside the files: nothing is selected.
   Shared links, Trash and Devices sit at
   the bottom of the side bar, above your name and "Sign out".
   Delete a file, then Trash: it opens like a folder (not a window), with
   where it was and when; switch between your shared folders at the top,
   search in it, "Put back" brings it back to its folder.
3. Photos: pictures appear by month, with the date they were taken. Copy
   old phone pictures in over the network (the copies get today's file
   date), open Photos, wait a minute and open it again: they move to the
   month they were taken in. On the
   Hub page › "Settings": make personal folders for those missing. Add
   shared folders "Fotos" and "Misc" with pictures in them: without any
   setting, Photos shows anna's own `Photos/` folder and "Fotos" (only
   if she may open it), not "Misc". In Photos › "Settings" untick all
   libraries: "Fotos" stays gone. In the same dialog, switch where Photos
   keeps its pictures to "A folder
   per person on" a pool with a limit: Storage › Shared folders lists
   `anna-photos` with that limit. In the Hub's "Settings" choose a pool for thumbnails: they are
   made in `.alvaos-hub/thumbs` on it.
4. A file › Previous versions (needs a restore point, see step 6).
   Open a .txt file › Edit, change it, Save (or Ctrl+S): it is changed over
   SMB too, and the old one is in the trash.
5. Share link: read-only, then a "drop box" with a limit; open it in a
   private window and upload into the drop box.
   Drag a folder with subfolders (and an empty one) from the computer into
   Files: the same tree appears, with one row while it uploads; New ›
   Upload a folder does the same. As `anna`, right-click a folder of her
   own › Share with people… › tick `ben`, "Look at and download": ben
   sees "<folder> (from anna)" in Files and over WebDAV, can open and
   download but not change; switch to "Also add, change and delete": ben
   adds a file, anna sees it (also over SMB, owned by anna). Stop sharing:
   it is gone for ben.
6. On a phone: open it, "Add to home screen" (needs HTTPS, step 9).
7. WebDAV: Windows "Map network drive" or Finder › `http://alva-test:8091`.
8. Calendar (as `anna`, who has a personal folder): drag in the week to
   make an event, drag it to another day, pull its lower edge; make one
   that repeats every week; add a calendar "Work" in another colour and
   hide it; add a task with a day (it shows in the calendar) and tick it in
   the tasks panel. Hub page › Calendar › "Settings" › Family
   calendars: tick "Family": anna changes it, someone with read-only
   access only looks. Try month, schedule and the 3 days on a phone.
   On a phone: Calendar › "On your phone and computer" › follow the steps
   (iPhone: install the certificate first, step 9). The calendars and tasks
   show up; an event made on the phone appears in the Hub after a reload,
   one changed in the Hub reaches the phone; the Family calendar is
   read-only on the phone for someone with read-only access. Android: the
   same with DAVx5.
9. Chat: Settings › AI: set up an AI service (Ollama at home is
   enough) with two models. Hub page: switch Chat on. In the
   Hub: a new chat, switch the model, "Think" on with "High" (a thinking
   model like qwen3 shows "Thought for … seconds"), stop an answer, rename
   and delete a chat. Ask it about the NAS: it does not know and cannot
   change anything.

## 5. People and space limits

1. Users (its own page) › Add person `ben` with a personal folder on the
   pool and a limit of 1 GB.
2. As `ben`, copy more than 1 GB in: it stops at the limit; the dashboard
   warns at 90 %. **(only on a real machine: needs Btrfs quotas)**
3. Storage › Shared folders › give "Files" a limit, then remove it again.
4. In the Hub as `ben`, open the personal folder: the sidebar shows "… of
   1 GB used", the same as Storage › Shared folders, amber above 90 %.

## 6. Backup

1. Backup › Your files › Settings: back up automatically, every hour.
2. "Back up now"; then change a file and "Restore…": what, from when, how
   ("Get single files back"). Also "Put the whole folder back".
3. **Backup disk (only on a real machine):** plug in disk 4 / a USB disk.
   Backup › Your files › Settings › USB backup disk › Set up offers it:
   erase and use it; the first copy starts by itself. The card shows the
   copy and then its time. "Manage" › "Safely remove": "Safe to unplug";
   unplug it; plug it in again: after at most 10 minutes it copies again.
   "Restore…" lists the copies (marked "USB"); single files can be got back
   while it is connected. Unplugged, Storage shows it as
   "Backup disk · Not connected" and no alarm goes off.
4. Buddy Backup with a second AlvaOS (a second VM) if you have one, both
   with AlvaOS Link on and **no router setting on either side**: on the
   first, Backup › At a friend's › Pair a buddy › "I send a code"; on the
   second, "I got a code". A short wizard asks what to send, when and how
   much space; the same is under "Settings" on the buddy afterwards.
   Both list each other (status "Connected", then the time last seen).
   Start a backup: it runs through Link (a direct connection when
   possible; slower through a relay). A buddy paired before the update says
   "repair": pair again. Settings › AlvaOS Link lists the buddy, too.
   Recovery kit: make one, restore on a fresh NAS: the Link address stays.

## 7. AlvaOS Link (away from home)

Needs the NAS with the internet and a phone on mobile data (Wi-Fi off).

1. `systemctl status alvaos-link` is active (not in a restart loop: `journalctl -u alvaos-link -n 20`). Settings › AlvaOS Link
   shows the switch on, the sentence "Phones and buddies can reach this NAS
   from anywhere" and a Link address (a long code, shown short).
2. Switch off: the sentence says it is off, `systemctl status` still runs
   but nothing connects. On again: running within a few seconds.
3. Hub › Devices › show the QR code: its text under the code says
   the phone also works away. Scan it with the app **on mobile data** (not
   at home): "Connecting…" then the Hub opens. The settings of the app say
   "Through AlvaOS Link". The NAS list under AlvaOS Link names the phone.
4. Pair the phone at home, then switch Wi-Fi off: the Hub, Files and the
   photo backup keep working (the first start away can take some seconds).
5. Devices › sign the phone out: it is gone from the list under
   AlvaOS Link and can no longer reach the NAS.
6. No router setting was needed anywhere, and no account.
7. The app build without the Link library (CI step "Build the Link library
   failed"): the app still works at home; settings say "not available in
   this build".
8. A NAS that had the old Remote access (Tailscale, Cloudflare, WireGuard)
   on: after the update there is no Remote access page, `ip link` shows no
   `remote0`, and old buddies show "repair" (see 6, step 4).

## 8. Apps

1. Apps › install one (e.g. Jellyfin): the dialog asks only what is needed
   and the top bar shows the progress. Open it, restart it, update it.
2. Uninstall it; its data folder stays unless you choose otherwise.

## 8b. Virtual machines (a computer with VT-x/AMD-V, on, in the BIOS)

1. Virtual machines › *Set up*, choose a pool: QEMU and the firmware are
   installed, and Storage › Shared folders lists `VMs`. On a machine without
   virtualization the page says why and offers nothing else.
2. Put a Linux installer (.iso) into `VMs/ISOs` (the Hub › Files as
   administrator uploads it). *New virtual machine* › Linux, the installer,
   Create › Start › *Open screen*: the installer shows, the keyboard and mouse
   work. Install, then Settings › Installer: None, start again: it boots from
   its disk.
3. *Shut down* asks the guest to power off (it does, within a minute);
   *Switch off* stops it at once. Restart the NAS with a machine running and
   "start with the NAS" on: it stops cleanly before the disks go, and
   starts again afterwards.
4. A Windows 11 machine (the ISO in `VMs/ISOs`): the installer starts without
   complaining about the TPM or Secure Boot. Forward a port (3389) and
   reach it from another computer.
5. Delete a machine: its folder in `VMs` is gone. Space limits and restore
   points of `VMs` work like for any shared folder.
6. HTTPS: open the admin page over `https://` and the screen: it uses port
   9445 (the NAS's certificate has to be trusted there too).
7. Disk size: shut a machine down › Settings › Disk 80 → 120 › Save. Start
   it; in Windows, Disk Management shows 40 GB unallocated after C:,
   "Extend Volume" takes it. A smaller number is refused.
8. Settings › Disks, network and devices:
   - Second disk 50 GB: Windows shows a new disk to initialise.
   - Second CD `virtio-win.iso`: install the drivers in Windows, then tick
     "Fast disks and network": it still starts, Device Manager shows
     VirtIO devices.
   - "Its own address at home": the router lists the machine with its own
     address; a laptop at home reaches it (RDP) without a forwarded port.
     After stopping it, `ip link` on the NAS shows no `mvt…` left.
   - A USB stick ticked: it shows up in the machine, not on the NAS.
   - A second graphics card (not the one with the NAS's screen, IOMMU on in
     the BIOS): the machine shows it in Device Manager; after stopping,
     Apps › Graphics card shows it back on its own driver.
   - Priority low: a big copy to the NAS stays fast while the machine works.

## 9. HTTPS

1. Settings › Sign-in & security › Secure address (HTTPS) › "Set up a
   device": pick the device, download the certificate, install it as
   trusted (steps in the dialog).
2. Open `https://alva-test:8443`: no warning. Files on 9443.
3. In the same dialog, under "Details", turn on "Only allow the secure
   address" (only possible from the https page): plain
   `http://…:8080` now goes to https.

## 9b. SSH (Settings › Security)

1. Turn SSH on. `ssh root@alva-test` signs in with the admin password.
2. Add your Ed25519 public key, turn password sign-in off, save:
   `ssh root@alva-test` signs in with the key, a password is refused.
3. The same key must **not** sign in as any other account with a shell
   (`ssh someone@alva-test`), and a key in an account's own
   `~/.ssh/authorized_keys` (also `/root/.ssh/authorized_keys`) still works.
4. Change the port to 2222 and save: an open SSH session stays, new ones
   need `-p 2222`.
5. Break the main config on the console (add a line `Bogus yes` to
   `/etc/ssh/sshd_config`), then save in the page: it says SSH did not
   accept the settings and nothing changed; remove the line again.

## 10. Assistant

1. Settings › AI: Ollama on another computer (`ollama pull
   llama3.1`, start it with `OLLAMA_HOST=0.0.0.0`) or a cloud service.
   "Try it" answers.
2. The robot button at the top: "How is my NAS doing?", "Why did the last
   backup fail?", "How full are my disks?". It names what it looked at.
3. Switch to "Suggest changes, I confirm": "Make a shared folder Photos for
   anna" › a card with "Do it" appears; nothing happens before "Do it".
4. Links in answers (like "Storage › Shared folders") open the right page.
5. Edit › "Also run terminal commands": asks the password (a wrong one is
   refused). Ask "Which folder in my pool is the biggest? Use a command": the
   card shows the exact command and "Run" / "Don't run"; nothing happens
   before "Run". After it, the output appears and the assistant sums it up.
   Notifications has a line with who ran what. Ask it to delete a test file:
   the card is red and says what is risky. Turn the assistant off and on:
   commands are off again.
6. Monitoring with a sleeping disk (Storage › disk sleep, wait): Temperature
   shows "Asleep" and the disk does not spin up.

## 10b. Terminal (Settings › Command line)

1. "Open terminal": a prompt as `alvaos`. `ls /mnt/alvaos`, `df -h`, a long
   `top` (q to quit), resize the window: the terminal follows.
   `sudo -i` is refused (no root shell).
2. Over HTTPS (9443 for the page): the terminal opens on 9446 once the
   certificate is trusted.
3. Sign out in another tab: the terminal closes within half a minute.
   Leave it 30 minutes without typing: it closes and says why.
4. Assistant: ask "why is my NAS slow?" and "is Samba running?": the answer
   shows "Ran: `ps …`" / "Ran: `systemctl status … smbd`". At the "ask"
   level, ask it to restart Samba: it proposes, and runs only after the click.
5. **(only on a real machine)** "Open as administrator": asks the admin
   password (and the 2FA code); a wrong one is refused. `id` says root.
   Leave it 10 minutes: it closes. Sign out elsewhere: it closes within
   seconds.

## 11. Notifications, disks, power

1. Settings › Notifications: email, or Telegram › "Set up" (paste the bot
   token, "Save and continue", send the shown message to the bot, "Check
   pairing") › "Send a test".
2. Pull a data disk out of the mirror (VM: detach disk 3): the dashboard and
   the notification say a disk is missing; files are still there. Put it
   back / replace it in Storage.
3. Settings › Power: disk sleep; restart and shut down from the web page.

## 11b. UPS (only with a real UPS on USB)

1. Connect the UPS by USB. Settings › Power › Battery backup › UPS names it
   (for example "American Power Conversion Back-UPS ..."). "Set up", keep
   "When the battery runs low": after a minute or two the row reads
   "On mains · 100% · about N min".
2. Pull the UPS's plug from the wall: within 30 seconds the bell says "The
   power failed" and the row turns red "On battery". Plug it back in: "The
   power is back".
3. Change to "After 2 minutes on battery", pull the plug and wait: the bell
   says "Shutting down", the NAS shuts down cleanly, the UPS switches its
   outlets off a little later. Plug it back in: with "Restore on AC power
   loss: Power on" in the BIOS the NAS starts by itself, and the pools,
   shares and apps come back.
4. Unplug the USB cable: after a minute the alerts say "The UPS does not
   answer". Plug it back.
5. "Change" › "Turn off": the row offers "Set up" again and nothing shuts
   down in a power cut.
6. Note the UPS model and whether it worked; models that need another
   driver than usbhid-ups or nutdrv_qx are worth an issue.

## 12. Graphics card (only with a real card)

1. Apps › "Graphics card" (top right) lists the card with its model;
   "Details" shows the driver. An old link to Settings graphics opens it too.
   An NVIDIA card of the Kepler generation or older is reported as not
   supported and offers no install.
2. Intel/AMD: "Install video drivers"; the top bar shows the progress;
   afterwards the state is "Ready" (after a restart if the card had no
   driver before).
3. NVIDIA: install the driver (a few minutes, progress in the top bar),
   then "Restart now";
   after the restart the driver reads "nvidia" and the state is "Ready".
   With Secure Boot on, the NAS asks for the MOK key on its screen once.
4. NVIDIA on an older kernel than the newest offered (install the ISO,
   skip updates): the install stops right away with "Install the system
   updates ... restart the NAS"; after doing that it works. An interrupted
   install (switch off during it) offers "Repair package setup".
5. Apps: install Jellyfin, open it in Apps › Installed › "Graphics card",
   turn it on (the app restarts). In Jellyfin turn on hardware
   acceleration as the line under the switch says and play a video that
   needs converting: the dashboard shows the transcode using the card
   (`intel_gpu_top` / `radeontop` / `nvidia-smi` on the NAS show load).
   Turn it off again: Jellyfin still starts. Ollama with an NVIDIA or AMD
   card: `ollama ps` in the app's terminal shows "GPU". NVIDIA: if
   NVIDIA's driver was installed before this version, Apps › Graphics card
   offers "Install what apps need" (the container toolkit) first.

## 12zzo. UX pass 3 (2026-12-21)

1. Switch the NAS off (or pull its network) with a page open: it says it cannot reach the NAS, nothing reads "Healthy" or "Online"; it carries on by itself when the NAS is back.
2. Settings › Power › Restart: a "Restarting…" screen, then the page comes back. Shut down: "Shutting down", no error messages.
3. Fill a pool past 85 % and 95 %: dashboard and Storage say "Almost full" / "Full" and offer "Free up space".
4. Break a backup (unplug the target): Backup says in plain words what failed and the next step; the raw text only under "Details".
5. Pull a data disk from a mirror: the pool shows "Missing disk" with "Replace", and the dialog starts on it. **(a failing disk and its read/write error alert: only on a real machine)**
6. Delete a file in Files and a picture in Photos: "Undo" brings it back. In a folder someone shared with you there is no Undo.
7. Hub page and Updates: no settings on the page, only behind "Settings" / "⋯". "Send feedback" is in the account menu; no banner or floating button.
8. From a phone open the addresses shown (`name.local`). **(only on a real network)**

## 12zzn. UX pass 2 (2026-12-21)

1. A first-time user, on a 1366×768 laptop: every dialog fits without scrolling; dashboard, setup and Settings read without small-print hunting.
2. Users is in the side bar on every page; Storage has only Pools, Disks and Shares.
3. Storage › Create pool: only the disks are asked; name and protection are under "Advanced". Add share: name and who; the rest under "More options".
4. Start an app install, an update and "Check data now": the top bar shows each with its progress, also after a reload and on another page; a finished or failed one says so. **(real update and driver progress: only on a real machine)**
5. Settings › change the password with 2FA on: the code is asked; other devices are signed out; `su` in the terminal and SMB take the new password.
6. Hub: turn the Hub off for a person and sign in as them: the page says why. If a sign-in loop ever shows, write down the message.

## 12zzm. Design refresh for 1.0-rc1 (2026-12-19)

1. Every page, light and dark, on a computer and a phone: one big title, no UPPERCASE labels, cards without hard borders, at most one blue button per view (dialogs aside). Tabs scroll sideways on a phone.
2. Sizes: Dashboard, Storage, Backup, Apps and VMs show the same size for the same disk ("4 TB", not "3.6 TB" on one page and "4 TB" on another). A share with a limit of 100 GB shows 100 GB.
3. Dashboard: "X TB free of Y TB"; "Updated just now" changes to "1 minute ago"; with an update waiting the top says "Everything is fine" and the Updates card says the version.
4. Settings: old links work (system.html#network opens General, #link Remote access, #graphics goes to Apps). On a computer the sections are a list on the left.
5. Storage › Create pool with an HDD and an SSD free: neither mix is ticked for you; ticking both shows a warning. "Replace" shows only on a failing disk.
6. Backup › Your files: "Restore…" asks what, from when and how; "Delete this restore point" is there and asks first. At a friend's without a buddy: one card with "Pair a buddy".
7. Apps › App store: Popular, chips, Install opens the dialog (Escape closes it). Installed: a card opens the detail; "Update all apps" on the Updates page with two apps that have updates.
8. Sign-in: wrong password says so; with Caps Lock on a warning shows.

## 12zzl. Files, Photos and Chat for 1.0 (night of 2026-11-28)

1. Files › star a file and pin a folder in one browser; open the Hub on the phone (or another browser): Starred, Recent and the pinned folder are the same there. The first browser that had lists from before brings them along once.
2. Files › select three files in one folder › Rename (or right-click › "Rename 3 items…"): replace text, then "One name with a number for each"; the preview shows the new names and marks names that are taken. Rename two files to each other's names (a.jpg ↔ b.jpg): both are swapped, nothing is lost.
3. Share link for a file with "It can be downloaded: Once": the person with the link downloads it once; the second time the page says it was downloaded as often as it may. Shared links shows "opened 1 time … 1 of 1 downloads". A video in a folder link plays and can be skipped through without using up downloads. "End all my links" ends only your own links (an admin's other people's links stay).
4. Files › Activity: upload, rename, move, delete and share something; each shows with your name and the folder; a second person who can open the same shared folder sees your changes, not those in your personal folder. Copy 200 files into a folder from the computer drive (WebDAV): it is one line ("added … and 197 more"), not 200. Changes over SMB are not in it (said on the page).
5. Photos › an album › "Share with everyone here": another person opens Photos and sees the album with "from <name>"; pictures open (also HEIC and videos) and download; they cannot delete, heart or add to their albums from it. "Stop sharing": it is gone for them at once (within a minute).
6. Hub page (admin) › Chat › "Settings" › "Each person may send 20 messages a day": Chat shows "You can send 20 more messages today"; after the 20th the next message says the limit is reached. Another person has their own 20.
7. Assistant (admin pages): ask "How full are my disks?": the answer appears word by word; while it looks at something it says "Looking at storage pools". At the "ask" level confirm a proposed change: Notifications has a line "Assistant: …" with who confirmed it.
8. Windows desktop app: Files as a drive still connects (now through the Windows API instead of `net use`); while it connects, Task Manager › Details › command line of `net.exe` no longer shows the token (there is no `net.exe` at all).
10. Virtual machines: a machine that is off › Snapshots › Take a snapshot now; start it, change something in it, shut it down; Snapshots › Go back to this: the change is gone. While it runs, Snapshots says to shut it down first.
11. Files › search › Inside documents: a word from a PDF, a Word file and a text file finds all three, with the words around it (list view); on an existing NAS PDFs are found only after `apt install poppler-utils` (new installs have it).
12. Buddy Backup: a buddy with automatic sending on, every day at a time a few minutes from now: the send starts by itself at that time (Notifications: "Buddy backup completed"), and not again that day. Pull the network of the buddy: the next send fails, is tried once more an hour later, then waits for the next day. With a UPS on battery nothing is sent.
13. Hub page › Contacts › "Settings" › Address books › Family: Contacts shows "Mine" and "Family"; a contact added in Family is seen by everyone who may open Family; someone who may only look cannot add. DAVx5 or an iPhone shows a second address book "Family · Contacts".
14. Chat with a model that can see (llava, gpt-4o, Gemma 3, Qwen-VL): Picture › a phone photo: it shows small in the box; ask what is on it: the answer describes it; the chat reopens later with the picture. A model that cannot see answers with an error, nothing breaks.
15. Chat › Add › a PDF invoice and a Word file: they show as chips ("reading…" for a moment); ask "How much is the invoice?": the answer uses the file. A scanned PDF without text says "No text was found".
16. Calendar › an event in 20 minutes with "15 minutes before": a phone that syncs the calendar (DAVx5 with Etar, or an iPhone) reminds 15 minutes before. Set a reminder on the phone: the Hub's editor shows it.
17. Settings › AlvaOS Link › Own relay: an `iroh-relay` on a VPS (https://relay.example.org): after Save, "In use now" shows it; the phone on mobile data still reaches the Hub. Empty and Save: the public relay is back.
18. Virtual machines › New › Home Assistant OS: the card shows "Downloading …%", then Start works; the screen shows Home Assistant's address; http://<address>:8123 opens the onboarding. Pull the network during the download: "Try again" appears and finishes it.
19. Contacts: a contact with a photo on the phone (synced over CardDAV) shows the photo in the Hub; add a photo to a contact in the Hub: the phone shows it after the next sync.
20. Apps › Plex and Frigate install and open (Plex: claim code from plex.tv/claim in the field); with an Intel card turned on for the app, Plex transcodes in hardware (Plex Pass) and Frigate decodes with `preset-vaapi`.
9. Backup disk with a folder whose name has a space ("Family Photos"): after the update the next copy is small (it goes on in the folder of before), not a full copy again.

## 12zzk. Security fixes: sign-in file, two-factor codes, web files

1. Update from the previous version to this one: `ls -l /var/lib/alvaos/auth.json` shows `-rw-------` owned by `alvaos`, and the Web UI still signs in.
2. Settings › Security › two-factor (with an app): sign in with the password, enter a wrong code five times: the sign-in asks for the password again. The right code works on a new sign-in.
3. Open the Web UI and a page (`/index.html`, `/app.js`): they load. `curl --path-as-is 'https://NAS:8080/..%2Fetc%2Fhostname'` answers 404.
4. Apps: install an app from the store (compose check): it still installs and starts. Only a hand-written compose file with `include`, `env_file`, `network_mode: host` or `build` is refused.
5. Storage: attach a second disk to a pool (the policy's device checks) and check that the system disk is still refused.

## 12zzj. Installer and pages after the cleanup

Not run anywhere yet: the installer changes (`read -ra` for the disk and pool lists, removed colour variables) and the removed CSS rules.

1. Install in a virtual machine with a static address and the mask 255.255.255.0: the address and the mask show as before, and the Network settings have the /24 prefix.
2. Mirror install with two disks: both disks are used, and the Storage page lists both as the pool.
3. Pages look as before: Dashboard, Storage (pools, health, disks), Apps (installed and store), Hub (alerts and history panels), Settings › Remote access. Look for missing spacing or text that is not styled.
4. Settings › Storage › Health: the SMART and scrub schedules still save.

## 12zzi. Office in the Hub (EuroOffice)

1. Hub page (admin): switch Office on. The row shows "Getting the editor ready" with a bar; Docker pulls about 2 GB. When it is ready: "The editor is ready". `docker ps` has `hub-office`; it is not in the App Store. On an error the row says why and "Try again" works.
2. Files: double click a .docx, .xlsx, .pptx: the editor opens in a window and the document shows. Type, close: reopen, the change is there (it is saved as the person: `ls -l` shows their owner).
3. "New" › Document, Spreadsheet, Presentation: each opens empty and can be saved. Check that the generated .pptx opens.
4. Someone with read-only rights opens a file: the editor is read-only. A .doc, .xls, .ppt and a PDF open read-only.
5. Two people open the same document: both see the other's changes.
6. Away from home (Link) and in the computer and Android apps: the editor works (port 28082 is carried).
7. Turn Office off: the container stops and the port closes. Turn it on again: it starts without a new download.
8. If the editor says it cannot download the file or save: look at the Document Server's log (`docker logs hub-office`): the usual causes are a private address it refuses (`ALLOW_PRIVATE_IP_ADDRESS`), `host.docker.internal` not resolving, or a different JWT layout in the callback.

## 12zzh. Apps in the Hub's window and the side bar

1. Hub page (admin) › "Settings": show an installed app (say Jellyfin) and choose "Opens in: The Hub's window". Open the Hub (http://<NAS>:8090): the app is in the bar under "More" (or in the bar when you customize), and opens inside the Hub with Reload and "New tab". Video plays, the sign-in of the app works.
2. An app that forbids frames (Pi-hole, Vaultwarden) shows inside the window too. Choose "A new tab" for it: it opens in a tab again.
3. On the Hub over https (port 9443) the same app opens in a new tab, with a note.
4. "Customize" (foot of the bar): turn Contacts off, Jellyfin on, move Jellyfin up; Save. The bar changes at once; sign in as the same person on the phone: the same bar. "Back to the default" restores it. Another person has their own.
5. Computer app (Windows, Linux) and the Android app, away from home (Link): the app opens in the Hub's window there too. `127.0.0.1:28096` (app port + 20000) answers on the computer while the app is shown; hiding it in the Hub page closes the port within a minute.
6. Hide the app again on the Hub page: its proxy port (app port + 20000) stops answering within a few seconds (`ss -ltn`).

## 12zzg. Graphics cards: one per app, and the load

1. Dashboard, below the live strip: a row for each card (name, load, video memory, temperature, power). Run something on the card (a Jellyfin transcode, `ollama run`): the numbers move. An Intel card in the processor shows only the clock, and "shared with the NAS".
2. With an Intel card in the processor and a dedicated card: Apps › Jellyfin › Graphics card: "Use" offers both. Choose the dedicated one with the switch on: the app restarts; in Jellyfin (Dashboard › Playback › Transcoding) the hardware acceleration works with the default device. `docker inspect` shows only `renderD128` and `card0` inside the container.
3. Ollama with a dedicated card: `nvidia-smi` (or `rocm-smi`) shows the model loaded on that card, not on the other one.
4. Remove the chosen card (or turn off its driver): the app page says which one it falls back to, and the app still starts.

## 12zz. Release preparation: the Hub's new look, calendar, ZIP files

1. Hub page (admin): the Files, Photos, Calendar, Contacts and Chat rows have "Everyone | Only some people"; with "Only some people" the people show as chips, switch one off and sign in as that person: the app is gone. "Manage people" leads to Users.
2. Calendar (month): drag over three days on empty cells: the card says the three days; save, the bar covers them. Grab the right end of the bar and drag two days further: the bar grows. Drag its middle by one day: it moves by one day, not to the day under the grab. The same in the week's all-day row.
3. Calendar (week): drag the bottom edge of a timed event into the next day's column: the label says "Fri 14:00" and the event ends there.
4. Files: select three items, right click, "Download all as one ZIP": one ZIP with just those. A ZIP in a folder: "Unpack here" makes a new folder (never overwrites; "Name 2" when taken). "How big is it?" on a folder says size, files and folders.
5. "You use X of Y": in the sidebar of Calendar, Contacts and Chat and in the Photos header (only for people with a limit on their folder).
6. Update: install a new package while the Hub is on. The Hub page shows "Starting…" for a moment and then "Open the Hub"; it comes back without turning it off and on. With the Hub off, an update leaves it off.
7. Chat: ask for "Grüße aus Köln, Maß und Äpfel": the answer shows the umlauts (with a service that streams, like OpenAI or Ollama).
8. Hub › Devices › Connect a phone: the QR code does not flicker; the minutes count down.

## 12z. The Android app: AlvaOS in the Files app

1. Open the phone's Files app: the side menu has "AlvaOS – <NAS name>". Open it: the shared folders.
2. Open a picture and a PDF from there; open the same one again (fast, from the phone's copy). Change it on the NAS and open it again: the new one.
3. Make a folder, rename it, move a file into it, delete a file: all show in the Hub's Files (the deleted one in the trash).
4. In another app (Gmail, a notes app): "Attach" or "Save to" › AlvaOS › a folder. Saving a file with a name that is there makes "name (1)" or replaces it (the old one in the trash).
5. A read-only share: no "new folder", no delete.
6. Away from home (mobile data): the same, through Link.
7. Sign out in the app: the entry is gone from the Files app.

## 12x. The Android app: the new setup

1. Fresh install: a welcome screen (the logo glows and floats), "Get started" goes to "Connect your phone" (phone and NAS with lights travelling between them).
2. Scan the QR code: the lights speed up, the line closes in green, then "Connected to <NAS>" with a drawn check mark.
3. The cards: "Back up your photos" on, and the options (Wi-Fi only, charging only, deleting) as cards; switch backup off: the options dim. "Continue" asks for access to the pictures, then "Which albums?" (Camera is ticked), "Start the backup".
4. "All set" with rings, what was set up, "Open AlvaOS" opens the bar with the Hub apps.
5. Back button in the album step goes back to the cards. A phone that was signed in before the update shows no setup.
6. Settings › Accessibility › Remove animations: everything stands still, nothing is missing.

## 12b. The Android app: connect, the Hub, photo backup (Android 11 or newer)

1. On the phone open GitHub › Releases › the newest AlvaOS release and
   download `alvaos-android.apk` (between releases: Actions › "Android app"
   › the newest run › Artifacts › `alvaos-android`, unzip). Install it
   (allow "install unknown apps" for the browser once). Once the upload key
   is set up (`docs/ANDROID.md`), uninstall the old debug build once.
2. On a computer open the Hub, side bar › **Devices** › Connect
   a phone: a QR code and a code appear. In the app tap **Scan the QR
   code** and point it at the code: the app connects without a password
   and shows the Hub; the computer says "<phone> is connected" and lists
   it (last used, model, app version). Also try: scanning the QR code with
   the phone's own camera opens the app and connects; "Sign in with
   name and password". An old or used code says so.
3. The **Hub** tab: every app the person has (Files, Photos, Calendar,
   Chat, the store apps) works as in the browser; downloading a file lands
   in Downloads; uploading opens the phone's file picker; there is no
   "Sign out" in the Hub (it is in the app's Settings).
4. In the Hub on the computer › Devices: rename the phone, then
   **Sign out**: opening the app again says it was signed out on the NAS.
   Connect it again.
5. The **Backup** tab › Set up backup: allow pictures. Choose two albums
   (Camera and one more), keep "Only on Wi-Fi", tap "Back up these
   albums"; the tab shows "Backing up 3 of 40" while it runs. A notification shows the progress. In the Hub ›
   Photos the albums appear above the timeline (Camera · <phone>); the files
   are in Files › own folder › Photos › <phone> › <album>, with the date
   they were taken.
6. Take a new photo and **wait**, without tapping anything: within a minute
   or two (Wi-Fi, screen off is fine) it is on the NAS. That is the watcher
   for new pictures; "Back up now" does the same at once. Tap it again:
   nothing is uploaded twice. With "Only while charging" on (Settings) a new
   picture waits until the charger is plugged in; the Backup tab says
   "Waiting for the charger".
6a. A big first backup (hundreds of pictures): the Backup tab counts up
    live ("Backing up 120 of 600", each album "x of y backed up"). Lock the
    phone and wait ten minutes or more: it goes on by itself (Android ends
    a background job after ten minutes; the app starts the next one at
    once). Turn the NAS off in the middle: the tab says "Waiting for the
    NAS", turn it on, and it goes on without anything from you.
7. Delete a backed-up photo **on the phone** (Gallery, and empty the
   phone's own trash if it has one), "Back up now": on the NAS it is in
   the trash of the personal folder, not gone.
8. After choosing the albums the app offers "Keep deleting in sync":
   Allow, turn on AlvaOS, come back. Delete a backed-up photo **in the
   Hub** (Files › Delete), "Back up now" on the phone: it is gone on the
   phone without a question (at the latest when the app is opened next).
   With "Not now" instead, the app says "1 was deleted on your NAS" and
   Android asks once for each batch.
9. **Move** a backed-up photo into another folder in the Hub, "Back up
   now": nothing is deleted on the phone, nothing uploaded again.
10. "Change albums", untick one: its pictures stay on the NAS.
11. "Free up space": photos backed up and older than a month go from the
   phone (Android asks), they stay in Photos on the NAS.
12. Turn the phone's Wi-Fi off with "Only on Wi-Fi" on: no backup on mobile
    data until Wi-Fi is back.

## 12c. The app and the Hub look as one

1. In the app, Files: no side bar, no arrows, no status line at the bottom;
   the title is the folder; the shared folders are chips under the bar (when
   there is more than one); "⋯" has Show as a list, Shared links, Trash,
   Devices. The phone's back gesture goes up a folder.
2. Photos: the title says Photos, a card shows the backup ("Backing up 16 of
   32" with a bar, or "120 pictures backed up"; Open goes to the Backup
   tab), the albums are chips, an empty library fills the width.
3. Backup and Settings look like the Hub (the same blues, cards, icons)
   in light and dark; the colours do not follow the wallpaper.
4. Settings › Trash opens Files with the trash; Devices opens
   the list.

## 12e. Photos: favourites and albums

1. Photos › Select › tap a few pictures › Add to album › New album "Summer":
   the album opens with them; its chip is in the row; Photos in the app too.
2. Open a picture: the heart in the bar makes it a favourite (a small heart
   on its tile); the Favourites chip lists them; Select › "Remove heart".
3. In an album: Rename, Delete album (the pictures stay), Select › Remove
   from album. Add the same picture twice: it is there once.
4. A picture moved or deleted in Files drops out of its albums by itself.
5. Another person does not see these albums (they are in your own Photos
   folder, hidden); in Files they are `.alvaos` under Photos.

## 12d. Videos and more picture formats (browser and app)

1. Put an MP4 from a phone, a MOV, an MKV, an old AVI and a HEIC or TIFF
   picture in a folder: the grid shows a still of each video with a small
   play mark, and the pictures as pictures. Photos shows the videos in the
   timeline too.
2. Open the MP4/MOV/MKV: it plays (the first frames can take a moment on a
   big file); in the app the full-screen button works and the back gesture
   leaves full screen.
3. Open the AVI: "This video cannot be played in the browser as it is". Press
   "Make a copy that plays here": "Converting… 35%" and then it plays. Close
   and open it again: it plays at once (the copy is kept).
4. On a NAS without ffmpeg (`which ffmpeg` in Settings › Command line) the AVI
   says so and offers Download; MP4/WebM/MOV/MKV still play.
5. The HEIC/TIFF opens as a picture (HEIC needs `libheif-examples`; the
   installer brings it).

## 13. Updates

1. Updates (it checks by itself; settings, USB stick and history are
   behind "Settings" and "⋯"). When a newer signed release exists: install it; the
   page is away for a minute and comes back with the new version.
2. If an update fails, AlvaOS goes back to the version before by itself.

## What to send back

For each problem: the step number, what you expected, what happened, and if
possible a screenshot. Settings › Diagnostics has the logs.

## 12f Drop box notice

1. Make an upload link for a folder (Share link › Upload only) and open it in a private window.
2. Upload two files. In the Hub, Shared links shows "2 new" (reload once).
3. Open Shared links: the link says "2 new files"; close and reopen: the mark is gone.

## 12g Recent and Starred

1. Open two files in Files. Side bar › Recent lists them, the newest first.
2. Right-click a folder › Star. Side bar › Starred shows it; open it from there. Right-click again › Remove from Starred.
3. Sign in as another person in the same browser: the lists are different.

## 12h Contacts

1. Hub › Contacts: New contact (name, a phone number, an email, a birthday), Save; Edit, heart, Delete (asks twice).
2. Menu › Import a vCard file: export your contacts from your phone or Google as .vcf and import them. Import it again: "0 added".
3. iPhone: Settings › Contacts › Accounts › Add Account › Other › Add CardDAV Account; server = the Hub address, your AlvaOS name and password. The contacts appear. Change one on the phone, reload the Hub: the change is there. Change one in the Hub, pull to refresh on the phone.
4. Android: DAVx5, URL `https://<nas>:9443/dav/`; tick Contacts. Same checks.
5. Hub › Settings (admin) › Hub: turn Contacts off for someone: their phone says it is not turned on for them.

6. Contacts: give a contact a birthday; Calendar then lists "Birthdays" (read only) with a yearly all-day entry.

## 12i Search filters

Search for a word that matches different kinds of files. The chips above the results narrow them by kind and by when they changed; a kind that was not found has no chip.

## 12j Share to AlvaOS (Android)

1. In the phone's gallery or a file manager: select a picture and a PDF › Share › Save to AlvaOS.
2. Choose a shared folder: "Saving 1 of 2", then "2 files saved". In the Hub, Files › that folder › From phone has both.
3. Share the same files again: they arrive as "name (2).jpg" (nothing is overwritten).
4. Switch the phone to flight mode half-way through a large file: it should say "That did not work" and offer to try again.

## 12k Photos upload

Photos › Upload: choose a few pictures from the computer or phone. They appear in the timeline (newest by their own date) and are in Files › your photos › Uploads.

## 12l Backup warning

Switch off the NAS (or the Hub) for three days with backup on and the phone online: a notification "No backup for 3 days" appears once a day; after the NAS is back and a backup worked, it goes away. (Shortcut: set the phone's clock three days ahead.)

## 12m Time in the title

Calendar › Create: type `20:00 Choir` as the title › Save: the event is at 20:00 and called Choir. Try `19:30-21 Choir`, `Choir um 20 Uhr`, and `5 friends` (stays a title).

## 12n Add a birthday

Calendar › Create › Birthday: type a name and a year; choose "And make a new contact": the contact exists and the Birthdays calendar shows it. Again with "Add to a contact" and with "Only in the calendar" (a yearly entry in your own calendar). Try it on the phone too.

## 12o Quick wins

1. Calendar › Birthdays › the menu next to it: pick a colour. A contact born in 1985 shows "(41)".
2. Files: search, then the size chips narrow the results.
3. Share a folder with another person: in their Files side bar it says New until they open it.

## 12p Link on the phone

1. Install the app from CI, scan a QR code at home, then leave Wi-Fi: the
   Hub opens (see 7). Settings › "AlvaOS Link: On …".
2. A build without the library: settings say "not available in this build";
   nothing else breaks.

## 12q From the first real test

1. Files opens on your own folder, on a computer and on a phone. A folder shared with you that you cannot open is not where it starts.
2. Files: right-click a folder › Pin to side bar: it is under "Pinned"; the ✕ takes it away. Inside a folder, right-click the empty space › Pin this folder.
3. Photos with many pictures: the strip at the right edge shows years; drag it, the month shows next to the handle; tap a place on it to jump.
4. Calendar on a phone: tap a day (Month view): the Create window stays open and sits above the keyboard.
5. Back gesture (phone or app): open Devices, swipe back: it closes, and you are still in the same folder. Open the folder drawer, back: it closes. Open a picture, back: the viewer closes.
6. Swipes: from the left edge opens the folder drawer (not in the app); in the viewer swipe left and right for the next picture, down to close; in the calendar's month view swipe left and right for the next month; drag a window down by its top to close it.
7. Devices, shared links and previous versions are whole screens on a phone and in the app; the app's Settings › Devices opens it the same way. Pinned folders show as chips above the files in the app.
8. With "reduce motion" turned on in the phone's settings nothing slides.
9. In a browser, Devices › Sign out for the phone. On the phone, open the app or do something in the Hub: it shows the app's "Connect to your NAS" screen with the message that it was signed out, not the Hub's sign-in page.



## 12r Photos slider and Files home

1. Photos with a few hundred pictures: the strip at the right edge shows years with dots for the months. Move the mouse over it: the date under the pointer shows. Drag: the page follows; the bar sits on the year you are at.
2. Photos with only a few pictures: no strip.
3. Photos has no side bar and no folder button; Files has them again.
4. Open a deep folder in Files, go to Photos, then click Files: you are in your own folder, not in the deep one.
\n

## 12y The Windows drive (desktop app)

1. Windows 10/11: Settings › Files as a drive on. Windows asks "Do you want to install this certificate?" (once): Yes. A drive Z: appears in Explorer with the shares.
2. Open a file, create one, rename it, delete it: it is on the NAS (Files in the Hub).
3. A file over 50 MB opens with an error: that is Windows' limit; the sync folder has no limit.
4. Switch the drive off (or Quit): Z: is gone. Switch on again: no question this time.
5. Services › WebClient stopped: the error says to start it.
## 12yb The Windows sync folder (cloud files, desktop app)

Windows 10 1809 or newer, NTFS. Not run on a real Windows yet: please go through this once.

1. Add a sync folder (an empty folder): no switch is shown; the text says files download when opened. The folder appears in Explorer's side bar as "AlvaOS – <share>" and shows every file with a cloud icon within a few seconds.
2. Open a picture and a document: they open (a progress shows for a bigger file); the icon turns to a green check. Open a film: it starts at once.
3. Right-click a file: "Always keep on this device" (green circle) and "Free up space" (back to the cloud). Both work.
4. Make a new file and a new folder in it: after a minute they are on the NAS (Hub › Files); the file shows a green check. Save over an existing file in an editor: the NAS has the new content, the old one is in the trash.
5. Delete a file and rename another: on the NAS the same (deleted: in the trash). Move a file into a folder: moved on the NAS.
6. Change a file on the NAS (Hub): after a minute the placeholder updates (opens with the new content). Delete one on the NAS: gone here.
7. Change the same file here and on the NAS before a round: both are kept (`… (conflict …)`).
8. Quit the app: the folder stops answering (opening a cloud file fails); start it: it works again. Remove the sync folder in the app: only downloaded files stay.
9. If anything does not work: set `ALVAOS_CLASSIC_SYNC=1` (system environment variable), restart the app, and add the folder again: the old kind of sync folder.

## 12ya Files on demand (Linux)

1. Install the .deb (or `sudo apt install fuse3`). Add a sync folder with **Only download what you open**, an empty folder: it shows up with every file of the share at once (a few seconds), tray: "N files · 0 KB here".
2. Open a picture in the folder: it is fetched; the "…" window shows more "here". Open a big film: it starts at once.
3. Save a document in a text editor: it is on the NAS (Hub › Files) and the old version is in the trash. Make, rename, delete a file and a folder.
4. "Always keep on this computer": `Photos/`; go offline: those still open, others do not. "Free up space": the rest is freed.
5. Cut the connection while saving: the file stays, goes up in the next round after it is back. Quit the app: the folder is empty again (not mounted); start it: the files are back.
6. Remove the sync folder: unmounted; nothing on the NAS is deleted.

## 12w The sync folder (desktop app 0.6)

1. Set up a computer: after "Connected", keep "A sync folder" on, pick a share or a folder, "Keep it here". It appears in `~/AlvaOS/<share>/...` within a minute.
2. Make a file in that folder: it is on the NAS a few seconds later, with the same date.
3. Change a file on both sides before a round: both versions stay (`(conflict …)`).
4. Delete a file on the NAS: it lands in this computer's trash. Delete one here: it lands in the share's trash on the NAS.
5. Delete 25 files here at once: the app asks; try both "Bring them back" and "Delete them too".
6. Pause in the settings: nothing moves; switch back: it catches up. Tray: "Sync now", "Open the sync folder".
7. Windows (and Linux): the same, once each.
8. Sync folder "…" › Don't sync: add `*.mov`, save; a .mov in the folder is not sent, one on the NAS is not fetched, one synced before stays on both sides.
9. Copy a big folder in: the row shows "4 of 12 · name" and a bar; the "…" window lists what was sent. Pull the network cable in the middle: the file is tried again, no error shows for a short break.

## 12v The desktop app (Windows, Linux, macOS)

1. Install it from the release (Windows `.msi` or setup `.exe`; Linux `.deb`, `.rpm`, `.AppImage` or the Flatpak; macOS `.dmg`). Not signed yet: Windows "More info › Run anyway", macOS System Settings › Privacy & Security › Open anyway.
2. In the Hub: Devices › Connect a computer › Copy. In the app: Paste a link › it says "A link for anna on cygnus, works from anywhere" › Connect. A wrong or old code says so. Also try "Type the code" (at home) and "Name and password" (with two-step sign-in: it asks for the code).
3. "What do you want to use?": keep the window, tick the drive (Linux, macOS), start with the computer › Done. The Hub opens in a window, already signed in. The Hub's Devices lists the computer with a screen icon and its system.
4. The tray: the status line ("Connected to cygnus · direct · … ms"); Open AlvaOS; Open in the browser (signed in by itself, at `http://127.0.0.1:18090`); Show Files as a drive (Linux: GNOME Files › Other Locations; macOS: Finder); switch "Connected" off and on.
5. Away from home (phone hotspot): everything the same; the status may say "through a relay".
6. A download in the Hub's window lands in Downloads; a link to another site opens in the browser.
7. Thunderbird or GNOME Calendar: CalDAV at `http://127.0.0.1:18090/` with name and password: the calendars come, also away from home.
8. Restart the computer: the app starts in the tray (no window) and connects by itself.
9. In the Hub sign the computer out (Devices): within a minute the app shows "This computer was signed out on the NAS. Connect it again." In the app: Sign out › it is gone from Devices too.

## 12u AI: several services, who may use which, private chats

1. An NAS that had one AI service before: Settings › AI shows it as one
   service with its model; the assistant still answers; Chat still offers
   the models chosen before.
2. Settings › AI › Add a service: Ollama Cloud (or OpenRouter as "Another
   OpenAI-compatible service") with its key. "Find models" lists what it
   has; click two to add them, type a third ("asked when saved"). Save:
   the thinking models (gpt-oss, qwen3, deepseek-r1) show "thinks" (gpt-oss
   and models OpenRouter marks with `reasoning`: "thinks · low/medium/high"),
   asked from the service; nothing to change by hand. "Try it" answers. Edit
   it again: the key stays ("Saved. Type to replace it.").
3. The assistant: choose a model of the new service, Save; the robot answers.
4. Hub page › Chat: "All but these" › untick nothing, tick one model ›
   "People choose from" leaves it out › Save. Models for anna › "Of those,
   only these" › tick a whole service › Save: the line says what anna gets.
   In the Hub as anna: only those models, grouped by service; as ben: all
   but the one.
5. In the Hub: a model that answers at once has no "Think"; qwen3 has
   "Think" without Low/Medium/High; gpt-oss has both.
6. Formatting: ask for "a packing list as a table, a numbered plan with
   sub-points, a code example and a checklist": numbered list with
   sub-points indented, the table with lines, the code block with Copy, the
   checklist with boxes.
7. Private (ghost top right): ask two things in a row (it remembers the
   first), then New chat: it is gone, not in the list, and nothing new in
   `.alvaos/chat/` of the personal folder.
8. Pin one chat (⋯ › Pin: on top under "Pinned"), keep another (⋯ › Keep:
   a bookmark). Hub page: "Chats nobody used for" 7 days. A chat not used
   for 8 days (set the date of `updated` in `chats.json` back by hand)
   is gone the next time Chat opens; the pinned and kept ones stay.
10. Web search: Settings › AI › "Web search in Chat" on, "Try it" shows
    three titles. In the Hub a "Search" pill; ask "Weather in Bern
    tomorrow?": "Searching the web for …", then an answer with small [1]
    links and the sources below (opening in a new tab). Ask "and the day
    after?": it searches again with a sensible query. Hub page › Web search
    › Only some people › only ben: anna has no "Search" any more.
9. The flame on a chat (hover; on a phone always there): "Delete this
   chat?" › Delete: gone. The flame next to "New chat": "Delete all chats?"
   says how many go and how many stay; Delete: the others are gone, no
   animation. Again with "Also delete pinned and kept chats" ticked: the
   list is empty.

## 12t The phone stays signed in

1. Pair the phone, then in the Hub as admin switch two-step sign-in on and off (Settings). The phone stays signed in.
2. Restart the NAS (or the `alvaos-files` service) with the app open, then open the app again: it stays signed in (it may need a few seconds).
3. In the Hub › Devices sign the phone out: the app shows the connect screen within a few seconds of opening it. Changing the admin password does the same.

4. The release build (from the Play .aab or the signed APK) is minified: connect with the QR code, open a Link connection away from home, run a backup, play a video full screen and rotate. Nothing may crash.
5. In the Play Console the 16 KB and edge-to-edge warnings should be gone with the next upload.

## 12s The demo (Android app)

1. On the first screen "Try the demo" opens the app with Files, Photos, Calendar, Contacts and Chat: sample folders and files, 140 pictures with the time slider, events in the calendar, five contacts, a chat that answers. The yellow "Demo · sample data" mark is in the corner.
2. Create an event, a contact, a folder: it appears. Close the app completely and open it again: the changes are gone (nothing is kept) and the demo is still on.
3. Backup tab: only an explanation, no permission asks. Settings: "This is the demo" and "Exit the demo": it returns to the first screen.
4. Airplane mode: the demo works the same.
5. The same in a browser: open `http://<NAS>:8090/#demo`.

