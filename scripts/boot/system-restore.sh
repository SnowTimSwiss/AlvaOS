# shellcheck shell=sh
# Put a system restore point back as the running system, by swapping subvolumes.
# Sourced by the initramfs (busybox sh), by alvaos-boot and by the installer.
#
#   alvaos_restore TOP NAME MV
#     TOP   the system filesystem mounted at its top level (subvolid=5)
#     NAME  a restore point in TOP/system-snapshots
#     MV    an mv that knows --exchange (GNU coreutils)
#
# fstab and the boot menu both name the subvolume "@", so the restore point
# takes that name: a writable copy of it is exchanged with "@" in one step.
# Only the system disk is touched; the data pools are separate filesystems.

_ar_say() { echo "AlvaOS restore: $*"; }

alvaos_restore() {
    _ar_top=${1:?}
    _ar_name=$2
    _ar_mv=${3:?}
    case "$_ar_name" in
        ''|.*|*/*|*[!A-Za-z0-9._-]*) _ar_say "not a restore point name"; return 1 ;;
    esac
    _ar_src=$_ar_top/system-snapshots/$_ar_name
    if [ ! -f "$_ar_src/etc/fstab" ] || [ ! -d "$_ar_src/boot" ]; then
        _ar_say "$_ar_name is missing or not a system restore point"
        return 1
    fi

    _ar_new=$_ar_top/@alvaos-new
    _ar_cur=$_ar_top/@
    if [ -e "$_ar_new" ]; then
        btrfs subvolume delete "$_ar_new" >/dev/null || return 1
    fi
    btrfs subvolume snapshot "$_ar_src" "$_ar_new" >/dev/null || return 1

    if [ -d "$_ar_cur" ]; then
        # The boot loader on the disks belongs to today's GRUB modules, and
        # fstab to today's disks: both stay as they are now.
        for _ar_dir in x86_64-efi i386-pc; do
            [ -d "$_ar_cur/boot/grub/$_ar_dir" ] || continue
            rm -rf "${_ar_new:?}/boot/grub/${_ar_dir:?}"
            cp -a "$_ar_cur/boot/grub/$_ar_dir" "$_ar_new/boot/grub/$_ar_dir" || return 1
        done
        cp -a "$_ar_cur/etc/fstab" "$_ar_new/etc/fstab" || return 1
        # The list of restore points must not go back in time.
        if [ -f "$_ar_cur/var/lib/alvaos/backup_snapshots.json" ]; then
            cp -a "$_ar_cur/var/lib/alvaos/backup_snapshots.json" "$_ar_new/var/lib/alvaos/backup_snapshots.json" || return 1
        fi
    fi

    # What the web UI reads after the restart. The restore point was taken in the
    # middle of whatever ran then (an update), which is over now.
    if [ -d "$_ar_new/var/lib/alvaos" ]; then
        printf '%s\n%s\n' "$_ar_name" "$(date -u +%Y-%m-%dT%H:%M:%S+00:00)" > "$_ar_new/var/lib/alvaos/system_restored"
        if [ -f "$_ar_new/var/lib/alvaos/update_state.json" ]; then
            echo '{"status": "idle", "message": "", "progress": {"percent": 0}, "details": {}}' \
                > "$_ar_new/var/lib/alvaos/update_state.json"
        fi
        rm -f "${_ar_new:?}/var/lib/alvaos/jobs.json"
    fi

    if [ ! -d "$_ar_cur" ]; then
        "$_ar_mv" "$_ar_new" "$_ar_cur" || return 1
        sync
        return 0
    fi
    "$_ar_mv" --exchange -T "$_ar_new" "$_ar_cur" || { _ar_say "could not swap the system"; return 1; }

    # The system from before is now at @alvaos-new. Only the latest one is kept.
    for _ar_old in "$_ar_top"/@alvaos-before-restore-*; do
        [ -d "$_ar_old" ] && btrfs subvolume delete "$_ar_old" >/dev/null 2>&1
    done
    # Subvolumes inside the system (Docker may make some) are not part of a
    # snapshot; they move over. The snapshot has an empty folder in their place.
    btrfs subvolume list -o "$_ar_new" 2>/dev/null | sed 's/^.* path //' | while read -r _ar_path; do
        _ar_rel=${_ar_path#*@alvaos-new/}
        [ "$_ar_rel" = "$_ar_path" ] && continue
        rmdir "${_ar_cur:?}/${_ar_rel:?}" 2>/dev/null && "$_ar_mv" "${_ar_new:?}/${_ar_rel:?}" "${_ar_cur:?}/${_ar_rel:?}"
    done
    "$_ar_mv" "$_ar_new" "$_ar_top/@alvaos-before-restore-$(date -u +%Y%m%d-%H%M%S)" || true
    sync
    return 0
}
