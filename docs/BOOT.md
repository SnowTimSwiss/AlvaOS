# Starting AlvaOS: mirrored system disks, boot menu, going back

How the system disk starts, and what `scripts/boot/` does. It runs on the NAS
as `/usr/local/lib/alvaos-boot/alvaos-boot` (log: `/var/log/alvaos/boot.log`).

## Layout

| What | Where |
|---|---|
| EFI partition (`/boot/efi`) | partition 1 of every system disk |
| System (Btrfs, RAID1 in a mirror) | partition 2, subvolume `@` (includes `/boot`) |
| System restore points | subvolume `system-snapshots`, mounted at `/var/lib/alvaos/system-snapshots` |
| BIOS boot partition | partition 3 |

`alvaos-boot` changes only a system with this layout. Anything else is left as
it is.

## A mirrored system starts with one disk

- **Boot loader on both disks.** UEFI: `grub-install` writes the first disk;
  `alvaos-boot` copies its EFI partition to the second (including the fallback
  path `EFI/BOOT/BOOTX64.EFI`) and adds a firmware entry for it. BIOS: GRUB is
  installed on both disks. This is repeated at every start and after apt runs,
  so a GRUB update reaches both.
- **fstab** mounts `/boot/efi` and the restore points with `nofail` (30 seconds
  for the device). When the
  disk in fstab is gone, the other EFI partition is mounted there.
- **Missing disk.** The initramfs waits 30 seconds for it
  (`alvaos.degradedwait=` on the kernel line changes that), and only then mounts
  with `degraded`, for this start only. There is no permanent `degraded` option:
  it could split the mirror when a disk is merely slow.
- **The admin is told** by the "Storage pool is degraded" alert, which covers
  the system pool.
- **While the disk is missing** the boot menu stays as it is: GRUB's tools
  cannot examine the incomplete filesystem. For the same reason a Debian kernel
  or GRUB update can stop with an error then; after replacing the disk,
  `dpkg --configure -a` finishes it.
- **When the disk is back,** the next start converts blocks written meanwhile
  to two copies again (`balance ... soft`) and runs a scrub.

Never start one disk alone, then only the other one alone, and then both
together: both halves then have changes the other lacks, and Btrfs can be
damaged. Wipe one of them before putting them together.

### Replacing a dead system disk

There is no button for this yet. With the new disk in (here `/dev/sdb`, the
working one `/dev/sda`):

```bash
sgdisk --replicate=/dev/sdb /dev/sda && sgdisk -G /dev/sdb
mkfs.fat -F32 /dev/sdb1
btrfs filesystem show /                 # note the devid of the missing disk
btrfs replace start <devid> /dev/sdb2 /
btrfs replace status /
rm -f /var/lib/alvaos-boot/bios && /usr/local/lib/alvaos-boot/alvaos-boot sync
reboot
```

## Boot menu

Title "AlvaOS", AlvaOS colours (`scripts/boot/theme/`), 3 seconds, recovery
entries under "Advanced options". `10_alvaos` runs Debian's `10_linux` and
renames its entries (`10_linux` is switched off with `dpkg-statoverride`).

## Going back

Before every AlvaOS and Debian update a restore point `...-before-update` is
made (the last three are kept). The menu offers:

- **Go back to before the last update**
- **Older restore points**: up to three more, scheduled or made by hand.

The web UI's "Go back" and the installer's rollback do the same thing
(`system-restore.sh`): a writable copy of the restore point is exchanged with
`@` in one step. From the menu this happens in the initramfs before the system
is mounted; from the web UI it takes effect at the next start.

- The whole system disk goes back: programs, AlvaOS and its settings, users and
  shares as they were then. **Data pools are never touched.**
- GRUB's modules, `/etc/fstab` and the list of restore points stay current.
- The system from before is kept once, as `@alvaos-before-restore-*`.
- Choosing an entry again is safe.
- A restore point from before these boot files existed is started with today's
  kernel, which swaps and restarts once.

## Existing installations

The package update runs `alvaos-boot setup`: it installs the files, adds
`nofail` to fstab, rebuilds the initramfs (keeping the old one if the new one
lacks something), writes the menu (keeping the old one if the new one fails its
check) and brings the second disk's loader up to date. The package's `preinst`
makes the first restore point. A failed step never fails the update.

## The installer and the ready system image

The ISO carries `alvaos/rootfs.squashfs`, built by `installer/build-rootfs.sh`
from `installer/packages.list`. The installer checks its checksum, unpacks it
and then does what belongs to one machine: fstab, network, machine-id, SSH host
keys, boot loader, initramfs. Without a usable image it installs from the
internet as before (`ALVAOS_SKIP_ROOTFS=1` builds such an ISO).
