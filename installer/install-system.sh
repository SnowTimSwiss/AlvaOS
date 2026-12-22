#!/bin/bash
set -eE
set -o pipefail

# AlvaOS Installation Script
# This script installs AlvaOS to the target system with whiptail TUI and Mirror support

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Progress tracking (step counter for the log; the gauge position is set per step)
PROGRESS=0

# Log file for output redirection
# A private directory, so nobody can plant a symlink or flag file under a fixed /tmp name.
INSTALL_DIR="$(mktemp -d /tmp/alvaos-install.XXXXXX)"
INSTALL_LOG="$INSTALL_DIR/install.log"
BOOTNEXT_FLAG="$INSTALL_DIR/bootnext-set"
touch "$INSTALL_LOG"

# GUI Helpers
msg() {
    whiptail --title "AlvaOS Installer" --msgbox "$1" 12 70
}

confirm() {
    whiptail --title "AlvaOS Installer" --yesno "$1" 12 70
}

input() {
    whiptail --title "AlvaOS Installer" --inputbox "$1" 12 70 "$2" 3>&1 1>&2 2>&3
}

# Validate IPv4 address format
validate_ip() {
    local ip="$1"
    local IFS='.'
    local -a octets
    read -ra octets <<< "$ip"
    
    # Must have exactly 4 octets
    if [[ ${#octets[@]} -ne 4 ]]; then
        return 1
    fi
    
    for octet in "${octets[@]}"; do
        # Must be a number
        if ! [[ "$octet" =~ ^[0-9]+$ ]]; then
            return 1
        fi
        # Must be 0-255
        if [[ "$octet" -lt 0 || "$octet" -gt 255 ]]; then
            return 1
        fi
    done
    return 0
}

# Validate netmask
validate_netmask() {
    local mask="$1"
    local valid_masks=("255.255.255.255" "255.255.255.254" "255.255.255.252" "255.255.255.248" "255.255.255.240" "255.255.255.224" "255.255.255.192" "255.255.255.128" "255.255.255.0" "255.255.254.0" "255.255.252.0" "255.255.248.0" "255.255.240.0" "255.255.224.0" "255.255.192.0" "255.255.128.0" "255.255.0.0" "255.254.0.0" "255.252.0.0" "255.248.0.0" "255.240.0.0" "255.224.0.0" "255.192.0.0" "255.128.0.0" "255.0.0.0" "254.0.0.0" "252.0.0.0" "248.0.0.0" "240.0.0.0" "224.0.0.0" "192.0.0.0" "128.0.0.0" "0.0.0.0")
    for valid in "${valid_masks[@]}"; do
        if [[ "$mask" == "$valid" ]]; then
            return 0
        fi
    done
    return 1
}

# Get validated IP input with retry.
# Return codes: 0 = got a valid value (printed to stdout), 2 = user cancelled/escaped (caller should go back a step)
get_validated_ip() {
    local prompt="$1"
    local default="$2"
    local max_attempts=3
    local attempt=0
    local ip

    while [[ $attempt -lt $max_attempts ]]; do
        if ! ip=$(input "$prompt" "$default"); then
            return 2
        fi
        if [[ -z "$ip" ]]; then
            msg "IP address cannot be empty. Please try again."
            attempt=$((attempt + 1))
            continue
        fi
        if validate_ip "$ip"; then
            echo "$ip"
            return 0
        else
            msg "Invalid IP address format: $ip\n\nPlease enter a valid IPv4 address (e.g., 192.168.1.50)"
            attempt=$((attempt + 1))
        fi
    done

    msg "Too many invalid attempts. Using default: $default"
    echo "$default"
    return 0
}

# Get validated netmask with retry.
# Return codes: 0 = got a valid value (printed to stdout), 2 = user cancelled/escaped (caller should go back a step)
get_validated_netmask() {
    local prompt="$1"
    local default="$2"
    local max_attempts=3
    local attempt=0
    local mask

    while [[ $attempt -lt $max_attempts ]]; do
        if ! mask=$(input "$prompt" "$default"); then
            return 2
        fi
        if [[ -z "$mask" ]]; then
            msg "Netmask cannot be empty. Please try again."
            attempt=$((attempt + 1))
            continue
        fi
        if validate_netmask "$mask"; then
            echo "$mask"
            return 0
        else
            msg "Invalid netmask: $mask\n\nPlease enter a valid netmask (e.g., 255.255.255.0)"
            attempt=$((attempt + 1))
        fi
    done

    msg "Too many invalid attempts. Using default: $default"
    echo "$default"
    return 0
}

menu() {
    title=$1
    shift
    whiptail --title "AlvaOS Installer" --menu "$title" 16 70 5 "$@" 3>&1 1>&2 2>&3
}

checklist() {
    title=$1
    shift
    whiptail --title "AlvaOS Installer" --checklist "$title" 16 70 5 "$@" 3>&1 1>&2 2>&3
}

# Gauge helpers. The gauge reads "XXX / percent / text / XXX" blocks on stdout, so these
# must only be called inside the block that is piped into whiptail --gauge.
PROGRESS_PERCENT=0
set_gauge() {
    local percent=$1 text=$2
    [ "$percent" -lt "$PROGRESS_PERCENT" ] && percent=$PROGRESS_PERCENT
    PROGRESS_PERCENT=$percent
    printf 'XXX\n%s\n%s\nXXX\n' "$percent" "$text"
}

# update_progress PERCENT "What is happening": start a new step at a fixed position.
# The positions are weighted by how long each step really takes, so the bar moves evenly.
update_progress() {
    local percent=$1 step_msg=$2
    PROGRESS=$((PROGRESS + 1))
    set_gauge "$percent" "$step_msg"
    echo "[$(date +%T)] Step $PROGRESS ($percent%): $step_msg" >> "$INSTALL_LOG"
}

# Run apt-get inside the target and move the gauge from FROM to TO while it works.
# apt reports its own progress on APT::Status-Fd (downloads first, then unpack/configure);
# downloads take the first 40% of the range, installing the rest.
apt_with_progress() {
    local from=$1 to=$2
    shift 2
    local span=$((to - from)) last=-1 kind _pkg pct _rest whole now text
    chroot /mnt env DEBIAN_FRONTEND=noninteractive apt-get -o APT::Status-Fd=3 "$@" \
        3>&1 1>>"$INSTALL_LOG" 2>&1 |
    while IFS=: read -r kind _pkg pct _rest; do
        whole=${pct%%.*}
        [[ "$whole" =~ ^[0-9]+$ ]] || continue
        case "$kind" in
            dlstatus) now=$((from + span * whole * 40 / 10000)); text="Downloading packages... ${whole}%" ;;
            pmstatus) now=$((from + span * 40 / 100 + span * whole * 60 / 10000)); text="Installing packages... ${whole}%" ;;
            *) continue ;;
        esac
        [ "$now" -ge "$to" ] && now=$((to - 1))
        if [ "$text" != "$last" ]; then
            set_gauge "$now" "$text"
            last=$text
        fi
    done
}

# debootstrap prints one "I: ..." line per package and phase (retrieve, validate, extract,
# unpack, configure). Count them to move the gauge; around 650 lines for trixie.
debootstrap_with_progress() {
    local from=$1 to=$2
    shift 2
    local span=$((to - from)) lines=0 now line text="Downloading the base system..."
    debootstrap "$@" 2>&1 | tee -a "$INSTALL_LOG" |
    while IFS= read -r line; do
        case "$line" in
            "I: Retrieving"*|"I: Validating"*) text="Downloading the base system..." ;;
            "I: Extracting"*|"I: Unpacking"*) text="Unpacking the base system..." ;;
            "I: Configuring"*|"I: Installing"*) text="Setting up the base system..." ;;
            "I: "*) ;;
            *) continue ;;
        esac
        lines=$((lines + 1))
        now=$((from + span * lines / 650))
        [ "$now" -ge "$to" ] && now=$((to - 1))
        if [ $((lines % 5)) -eq 0 ]; then set_gauge "$now" "$text"; fi
    done
}

# The ready system image on the installer medium (build-rootfs.sh). Unpacking
# it takes the place of debootstrap and the package installation.
ROOT_IMAGE="${ALVAOS_ROOT_IMAGE:-/run/live/medium/alvaos/rootfs.squashfs}"
PACKAGE_LIST="${ALVAOS_PACKAGE_LIST:-$SCRIPT_DIR/packages.list}"

# True when there is an image, it can be unpacked and it is undamaged; a
# damaged medium falls back to installing from the internet.
root_image_usable() {
    [ -e "$ROOT_IMAGE" ] && command -v unsquashfs >/dev/null || return 1
    if [ -f "$ROOT_IMAGE.sha256" ]; then
        (cd "$(dirname "$ROOT_IMAGE")" && sha256sum --quiet -c "$(basename "$ROOT_IMAGE").sha256") \
            >> "$INSTALL_LOG" 2>&1 || { echo "The system image on the medium is damaged." >> "$INSTALL_LOG"; return 1; }
    fi
    unsquashfs -s "$ROOT_IMAGE" >> "$INSTALL_LOG" 2>&1
}

unpack_with_progress() {
    local from=$1 to=$2 line last=-1 now
    unsquashfs -f -percentage -d /mnt "$ROOT_IMAGE" 2>>"$INSTALL_LOG" |
    while IFS= read -r line; do
        [[ "$line" =~ ^[0-9]+$ ]] || continue
        now=$((from + (to - from) * line / 100))
        [ "$now" -ge "$to" ] && now=$((to - 1))
        if [ "$now" -ne "$last" ]; then
            set_gauge "$now" "Unpacking AlvaOS... ${line}%"
            last=$now
        fi
    done
}

# The image is the same for everybody: what must be a machine's own is made here.
new_machine_identity() {
    chroot /mnt systemd-machine-id-setup >> "$INSTALL_LOG" 2>&1
    ln -sfn /etc/machine-id /mnt/var/lib/dbus/machine-id
    chroot /mnt ssh-keygen -A >> "$INSTALL_LOG" 2>&1
    if [ -x /mnt/usr/sbin/make-ssl-cert ]; then
        chroot /mnt make-ssl-cert generate-default-snakeoil --force-overwrite >> "$INSTALL_LOG" 2>&1 || true
    fi
}

netmask_to_prefix() {
    local mask="$1"
    local IFS=.
    local octets
    read -ra octets <<< "$mask"
    local prefix=0
    for o in "${octets[@]}"; do
        case "$o" in
            255) prefix=$((prefix + 8)) ;;
            254) prefix=$((prefix + 7)) ;;
            252) prefix=$((prefix + 6)) ;;
            248) prefix=$((prefix + 5)) ;;
            240) prefix=$((prefix + 4)) ;;
            224) prefix=$((prefix + 3)) ;;
            192) prefix=$((prefix + 2)) ;;
            128) prefix=$((prefix + 1)) ;;
            0) ;;
            *) echo ""; return ;;
        esac
    done
    echo "$prefix"
}

wait_for_network() {
    local timeout_seconds="${1:-90}"
    local elapsed=0

    while [ "$elapsed" -lt "$timeout_seconds" ]; do
        if ip route | grep -q '^default' && getent hosts deb.debian.org >/dev/null 2>&1; then
            return 0
        fi
        sleep 2
        elapsed=$((elapsed + 2))
    done

    return 1
}

decode_plan_field() {
    local raw="${1:-}"
    printf '%b' "${raw//%/\\x}"
}

json_escape() {
    local text="${1:-}"
    text="${text//\\/\\\\}"
    text="${text//\"/\\\"}"
    text="${text//$'\n'/ }"
    text="${text//$'\r'/ }"
    printf '%s' "$text"
}

restore_pools_from_manifest() {
    local manifest_path="$1"
    local root_part="$2"
    local restore_root="/mnt/alvaos-restore"

    if [ ! -f "$manifest_path" ]; then
        msg "Manifest not found:\n$manifest_path"
        return 1
    fi

    declare -A POOL_NAME
    declare -A POOL_RAID
    declare -A POOL_MOUNT
    declare -A POOL_DEVCOUNT
    declare -A POOL_SELECTED
    declare -A POOL_NEW_ID
    declare -a POOL_IDS
    declare -a SNAPSHOT_ROWS

    while IFS='|' read -r rec f1 f2 f3 f4 f5 _; do
        [ -z "$rec" ] && continue
        case "$rec" in
            \#*) continue ;;
            POOL)
                local pid pname raid mountp devcount
                pid=$(decode_plan_field "$f1")
                pname=$(decode_plan_field "$f2")
                raid=$(decode_plan_field "$f3")
                mountp=$(decode_plan_field "$f4")
                devcount=$(decode_plan_field "$f5")
                [ -z "$pid" ] && continue
                if ! [[ "$pid" =~ ^[A-Za-z0-9_-]+$ ]]; then
                    msg "The manifest has a pool ID with unsupported characters. It was not used:\n$pid"
                    return 1
                fi
                case "${raid:-single}" in
                    single|raid0|raid1|raid5|raid6|raid10) ;;
                    *)
                        msg "The manifest has an unknown RAID level for pool \"$pname\": $raid"
                        return 1
                        ;;
                esac
                if [ -z "${POOL_NAME[$pid]+x}" ]; then
                    POOL_IDS+=("$pid")
                fi
                POOL_NAME["$pid"]="$pname"
                POOL_RAID["$pid"]="${raid:-single}"
                POOL_MOUNT["$pid"]="$mountp"
                if [[ "$devcount" =~ ^[0-9]+$ ]] && [ "$devcount" -gt 0 ]; then
                    POOL_DEVCOUNT["$pid"]="$devcount"
                else
                    POOL_DEVCOUNT["$pid"]=1
                fi
                ;;
            SNAPSHOT)
                SNAPSHOT_ROWS+=("$f1|$f2|$f3|$f4|$f5")
                ;;
        esac
    done < "$manifest_path"

    if [ "${#POOL_IDS[@]}" -eq 0 ]; then
        msg "The selected full-backup manifest has no pool entries."
        return 0
    fi

    local root_disk
    root_disk=$(lsblk -no PKNAME "$root_part" 2>/dev/null | head -n1 || true)

    declare -a ALL_DISKS
    while IFS='|' read -r dev size; do
        [ -z "$dev" ] && continue
        if [ -n "$root_disk" ] && [ "$dev" = "$root_disk" ]; then
            continue
        fi
        ALL_DISKS+=("$dev|$size")
    done < <(lsblk -dn -o NAME,SIZE,TYPE | awk '$3=="disk" {print $1 "|" $2}')

    if [ "${#ALL_DISKS[@]}" -eq 0 ]; then
        msg "No suitable disks available for pool restore."
        return 1
    fi

    local used_disks=""
    local pid
    for pid in "${POOL_IDS[@]}"; do
        local req pname raid opts item dev size selected selected_clean selected_count
        req="${POOL_DEVCOUNT[$pid]}"
        pname="${POOL_NAME[$pid]}"
        raid="${POOL_RAID[$pid]}"
        opts=()

        for item in "${ALL_DISKS[@]}"; do
            dev="${item%%|*}"
            size="${item#*|}"
            case " $used_disks " in
                *" $dev "*) continue ;;
            esac
            opts+=("$dev" "$size" "off")
        done

        if [ "${#opts[@]}" -eq 0 ]; then
            msg "Not enough free disks left for pool \"$pname\"."
            return 1
        fi

        if ! selected=$(checklist "Select exactly $req disk(s) for pool \"$pname\" (RAID: $raid)" "${opts[@]}"); then
            return 1
        fi
        selected_clean=$(echo "$selected" | tr -d '"')
        selected_count=$(echo "$selected_clean" | wc -w)
        if [ "$selected_count" -ne "$req" ]; then
            msg "Pool \"$pname\" requires exactly $req disk(s). You selected $selected_count."
            return 1
        fi

        POOL_SELECTED["$pid"]="$selected_clean"
        used_disks="$used_disks $selected_clean"
    done

    local summary="The following disks will be erased:\n"
    for pid in "${POOL_IDS[@]}"; do
        summary="$summary\n- ${POOL_NAME[$pid]} (${POOL_RAID[$pid]}): ${POOL_SELECTED[$pid]}"
    done
    if ! confirm "WARNING: $summary\n\nContinue with pool restore?"; then
        return 1
    fi

    mkdir -p "$restore_root"

    for pid in "${POOL_IDS[@]}"; do
        local pname raid mountp selected_list
        local -a selected_arr mkfs_cmd
        local pool_mount_dir

        pname="${POOL_NAME[$pid]}"
        raid="${POOL_RAID[$pid]}"
        mountp="${POOL_MOUNT[$pid]}"
        selected_list="${POOL_SELECTED[$pid]}"
        read -ra selected_arr <<< "$selected_list"

        if [ "${#selected_arr[@]}" -eq 0 ]; then
            msg "Internal error: no disks selected for pool \"$pname\"."
            return 1
        fi

        mkfs_cmd=(mkfs.btrfs -f -L "$pname")
        if [ "$raid" != "single" ] && [ "${#selected_arr[@]}" -gt 1 ]; then
            mkfs_cmd+=(-d "$raid" -m "$raid")
        fi
        local d
        for d in "${selected_arr[@]}"; do
            mkfs_cmd+=("/dev/$d")
        done

        if ! "${mkfs_cmd[@]}" >> "$INSTALL_LOG" 2>&1; then
            msg "Failed to create pool filesystem for \"$pname\".\nSee: $INSTALL_LOG"
            return 1
        fi

        local new_uuid
        new_uuid=$(blkid -s UUID -o value "/dev/${selected_arr[0]}" 2>/dev/null | head -n1 || true)
        if [ -z "$new_uuid" ]; then
            new_uuid="$pid"
            echo "[WARN] Could not read new UUID for restored pool $pname; using manifest pool ID fallback." >> "$INSTALL_LOG"
        fi
        POOL_NEW_ID["$pid"]="$new_uuid"

        pool_mount_dir="$restore_root/$pid"
        mkdir -p "$pool_mount_dir"
        if ! mount "/dev/${selected_arr[0]}" "$pool_mount_dir" >> "$INSTALL_LOG" 2>&1; then
            msg "Failed to mount restored pool \"$pname\"."
            return 1
        fi

        local row rp source_path snapshot_path source_rel target_parent snapshot_on_installer received_path final_path
        for row in "${SNAPSHOT_ROWS[@]}"; do
            IFS='|' read -r rp _ source_path snapshot_path _ <<< "$row"
            rp=$(decode_plan_field "$rp")
            [ "$rp" != "$pid" ] && continue

            source_path=$(decode_plan_field "$source_path")
            snapshot_path=$(decode_plan_field "$snapshot_path")
            [ -z "$snapshot_path" ] && continue
            snapshot_on_installer="/mnt${snapshot_path}"
            if [ ! -d "$snapshot_on_installer" ]; then
                echo "[WARN] Snapshot path not found: $snapshot_on_installer" >> "$INSTALL_LOG"
                continue
            fi

            source_rel=""
            if [ -n "$mountp" ] && [ "$source_path" = "$mountp" ]; then
                source_rel=""
            elif [ -n "$mountp" ] && [[ "$source_path" == "$mountp/"* ]]; then
                source_rel="${source_path#"$mountp"/}"
            else
                source_rel="$(basename "$source_path")"
            fi
            if [ -z "$source_rel" ] || [ "$source_rel" = "." ]; then
                source_rel="pool-root"
            fi
            case "/$source_rel/" in
                */../*)
                    msg "Snapshot path \"$source_path\" leaves the pool and was not restored."
                    return 1
                    ;;
            esac

            target_parent="$pool_mount_dir/$(dirname "$source_rel")"
            mkdir -p "$target_parent"

            if ! btrfs send "$snapshot_on_installer" | btrfs receive "$target_parent" >> "$INSTALL_LOG" 2>&1; then
                msg "Failed to restore snapshot $snapshot_path to pool \"$pname\".\nSee: $INSTALL_LOG"
                return 1
            fi

            received_path="$target_parent/$(basename "$snapshot_on_installer")"
            final_path="$pool_mount_dir/$source_rel"
            if [ "$received_path" != "$final_path" ]; then
                mkdir -p "$(dirname "$final_path")"
                if [ -e "$final_path" ]; then
                    if btrfs subvolume show "$final_path" >/dev/null 2>&1; then
                        btrfs subvolume delete "$final_path" >> "$INSTALL_LOG" 2>&1 || true
                    else
                        rm -rf "$final_path" >> "$INSTALL_LOG" 2>&1 || true
                    fi
                fi
                mv "$received_path" "$final_path" >> "$INSTALL_LOG" 2>&1
            fi
        done

        umount "$pool_mount_dir" >> "$INSTALL_LOG" 2>&1 || true
    done

    mkdir -p /mnt/var/lib/alvaos
    {
        echo "{"
        local idx=0
        local total="${#POOL_IDS[@]}"
        for pid in "${POOL_IDS[@]}"; do
            idx=$((idx + 1))
            local pname raid mountp selected_list pool_state_id
            local -a selected_arr
            pname="${POOL_NAME[$pid]}"
            raid="${POOL_RAID[$pid]}"
            mountp="${POOL_MOUNT[$pid]}"
            [ -n "$mountp" ] || mountp="/mnt/alvaos/${pname}"
            selected_list="${POOL_SELECTED[$pid]}"
            read -ra selected_arr <<< "$selected_list"
            pool_state_id="${POOL_NEW_ID[$pid]}"
            [ -n "$pool_state_id" ] || pool_state_id="$pid"

            printf '  "%s": {\n' "$(json_escape "$pool_state_id")"
            printf '    "name": "%s",\n' "$(json_escape "$pname")"
            printf '    "devices": ['
            local first_dev=1
            local disk_name
            for disk_name in "${selected_arr[@]}"; do
                if [ "$first_dev" -eq 0 ]; then
                    printf ', '
                fi
                printf '"%s"' "$(json_escape "/dev/$disk_name")"
                first_dev=0
            done
            printf '],\n'
            printf '    "raid_level": "%s",\n' "$(json_escape "$raid")"
            printf '    "mount_point": "%s",\n' "$(json_escape "$mountp")"
            printf '    "created_at": "%s"\n' "$(date -Iseconds)"
            printf '  }'
            if [ "$idx" -lt "$total" ]; then
                printf ','
            fi
            printf '\n'
        done
        echo "}"
    } > /mnt/var/lib/alvaos/pools.json

    return 0
}

# Cleanup function for error recovery
cleanup() {
    local exit_code=$?
    # Pipelines (the progress gauge) run in subshells that inherit the ERR trap. Leave the
    # message and the unmounting to the main shell, where the dialog is visible.
    [ "$BASHPID" = "$$" ] || return 0
    if [ $exit_code -ne 0 ]; then
        trap - ERR EXIT
        msg "Installation failed! \n\nPlease check the logs at $INSTALL_LOG" || true
    fi
    
    # The install-time dpkg/apt tweaks must never stay on the installed system, also not after a failure.
    rm -f /mnt/etc/dpkg/dpkg.cfg.d/zz-alvaos-installer /mnt/etc/apt/apt.conf.d/99zz-alvaos-installer 2>/dev/null || true

    # Unmount everything
    umount -l /mnt/sys 2>/dev/null || true
    umount -l /mnt/proc 2>/dev/null || true
    umount -l /mnt/dev/pts 2>/dev/null || true
    umount -l /mnt/dev 2>/dev/null || true
    umount -l /mnt/boot/efi 2>/dev/null || true
    umount -l /mnt 2>/dev/null || true
}

trap cleanup EXIT ERR INT TERM

rollback_from_snapshot() {
    local btrfs_entries=()
    while IFS='|' read -r dev size; do
        [ -z "$dev" ] && continue
        btrfs_entries+=("$dev" "$size")
    done < <(lsblk -ln -o NAME,SIZE,FSTYPE,TYPE | awk '$3=="btrfs" && $4=="part" {print "/dev/"$1 "|" $2}')

    if [ "${#btrfs_entries[@]}" -eq 0 ]; then
        msg "No Btrfs partitions found for rollback."
        return 1
    fi

    local root_part
    # Cancel is a normal choice, not a failed installation.
    if ! root_part=$(menu "Select Btrfs root partition for rollback" "${btrfs_entries[@]}") || [ -z "$root_part" ]; then
        return 0
    fi

    mkdir -p /mnt
    if ! mount -o subvolid=5 "$root_part" /mnt >> "$INSTALL_LOG" 2>&1; then
        msg "Failed to mount $root_part (subvolid=5)."
        return 1
    fi

    local snapshot_base="/mnt/system-snapshots"
    if [ ! -d "$snapshot_base" ]; then
        msg "No system snapshot directory found on this disk."
        return 1
    fi

    mapfile -t snapshot_names < <(find "$snapshot_base" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | sort -r)
    if [ "${#snapshot_names[@]}" -eq 0 ]; then
        msg "No snapshots found in $snapshot_base"
        return 1
    fi

    local snapshot_menu=()
    local snap
    for snap in "${snapshot_names[@]}"; do
        snapshot_menu+=("$snap" "System snapshot")
    done

    local selected
    if ! selected=$(menu "Select snapshot to rollback to" "${snapshot_menu[@]}") || [ -z "$selected" ]; then
        return 0
    fi

    local pool_restore_status="not_requested"
    local manifest_path="/mnt/@/var/lib/alvaos/full-system-manifests/${selected}.plan"
    if [ -f "$manifest_path" ]; then
        if confirm "Full backup manifest found for this snapshot.\n\nDo you also want to restore storage pools and data?"; then
            if restore_pools_from_manifest "$manifest_path" "$root_part"; then
                pool_restore_status="restored"
            else
                pool_restore_status="failed"
                if ! confirm "Pool restore failed.\n\nContinue with root rollback only?"; then
                    return 1
                fi
            fi
        fi
    fi

    # shellcheck source=../scripts/boot/system-restore.sh
    . /opt/alvaos/boot/system-restore.sh
    if ! alvaos_restore /mnt "$selected" mv >> "$INSTALL_LOG" 2>&1; then
        msg "Failed to go back to snapshot $selected.\nNothing was changed. See: $INSTALL_LOG"
        return 1
    fi
    # The pool restore wrote its pool list beside the system; it belongs inside.
    if [ "$pool_restore_status" = restored ] && [ -f /mnt/var/lib/alvaos/pools.json ]; then
        cp /mnt/var/lib/alvaos/pools.json /mnt/@/var/lib/alvaos/pools.json
    fi

    msg "Rollback done.\n\nSnapshot: $selected\nPool restore: $pool_restore_status\n\nReboot now to start it."
    reboot
}

# Logo
LOGO="
╔═══════════════════════════════════════════════════════════╗
║                                                           ║
║       █████╗ ██╗    ██╗   ██╗ █████╗  ██████╗ ███████╗    ║
║      ██╔══██╗██║    ██║   ██║██╔══██╗██╔═══██╗██╔════╝    ║
║      ███████║██║    ██║   ██║███████║██║   ██║███████╗    ║
║      ██╔══██║██║    ╚██╗ ██╔╝██╔══██║██║   ██║╚════██║    ║
║      ██║  ██║███████╗╚████╔╝ ██║  ██║╚██████╔╝███████║    ║
║      ╚═╝  ╚═╝╚══════╝ ╚═══╝  ╚═╝  ╚═╝ ╚═════╝ ╚══════╝    ║
║                                                           ║
║            Your homelab journey starts here!              ║
║                                                           ║
╚═══════════════════════════════════════════════════════════╝"

whiptail --title "Welcome to AlvaOS" --msgbox "$LOGO" 20 70

# Check if running as root
if [ "$EUID" -ne 0 ]; then 
    msg "Please run as root (use sudo)"
    exit 1
fi

# Wizard steps. Cancel/Back/Escape in any dialog moves one step back instead of
# crashing the installer. Pressing Cancel/Escape on the very first step exits cleanly.
STEP=0
while [ "$STEP" -lt 6 ]; do
    case "$STEP" in
        0)
            # Action Selection
            if ACTION_MODE=$(menu "Select Action" \
                "INSTALL" "Install AlvaOS (default)" \
                "ROLLBACK" "Rollback system from snapshot"); then
                if [ "$ACTION_MODE" == "ROLLBACK" ]; then
                    rollback_from_snapshot
                    exit $?
                fi
                STEP=1
            else
                exit 0
            fi
            ;;
        1)
            # Mode Selection
            if INSTALL_MODE=$(menu "Select Installation Mode" \
                "SINGLE" "Install on a single disk (default)" \
                "MIRROR" "Mirror (RAID1) on two disks"); then
                STEP=2
            else
                STEP=0
            fi
            ;;
        2)
            # Disk Selection
            AVAILABLE_DISKS=$(lsblk -d -o NAME,SIZE,TYPE | grep disk | awk '{print $1 " (" $2 ") off"}')
            if [ "$INSTALL_MODE" == "SINGLE" ]; then
                if TARGET_DISKS=$(checklist "Select target disk" $AVAILABLE_DISKS); then
                    TOTAL_DISKS=$(echo $TARGET_DISKS | wc -w)
                    if [ "$TOTAL_DISKS" -ne 1 ]; then
                        msg "Please select exactly ONE disk for Single mode."
                        continue
                    fi
                    TARGET_DISKS=$(echo $TARGET_DISKS | tr -d '"')
                    STEP=3
                else
                    STEP=1
                fi
            else
                if TARGET_DISKS=$(checklist "Select TWO target disks for Mirror" $AVAILABLE_DISKS); then
                    TOTAL_DISKS=$(echo $TARGET_DISKS | wc -w)
                    if [ "$TOTAL_DISKS" -ne 2 ]; then
                        msg "Please select exactly TWO disks for Mirror mode."
                        continue
                    fi
                    TARGET_DISKS=$(echo $TARGET_DISKS | tr -d '"')
                    STEP=3
                else
                    STEP=1
                fi
            fi
            ;;
        3)
            # Confirm disk wipe
            if confirm "WARNING: This will ERASE ALL DATA on: $TARGET_DISKS\n\nAre you sure you want to continue?"; then
                STEP=4
            else
                STEP=2
            fi
            ;;
        4)
            # Network Selection
            if NET_MODE=$(menu "Network Configuration" \
                "DHCP" "Automatic, DHCP (default)" \
                "STATIC" "Manual (Static IP)"); then
                if [ "$NET_MODE" == "STATIC" ]; then
                    STEP=5
                else
                    STEP=6
                fi
            else
                STEP=3
            fi
            ;;
        5)
            # Static network details. Cancelling any field goes back to network mode selection.
            if ! STATIC_IP=$(get_validated_ip "Enter Static IP address (e.g., 192.168.1.50)" "192.168.1.50"); then
                STEP=4
                continue
            fi
            if ! STATIC_NETMASK=$(get_validated_netmask "Enter Netmask (e.g., 255.255.255.0)" "255.255.255.0"); then
                STEP=4
                continue
            fi
            if ! STATIC_GW=$(get_validated_ip "Enter Gateway (e.g., 192.168.1.1)" "192.168.1.1"); then
                STEP=4
                continue
            fi
            if ! STATIC_DNS=$(get_validated_ip "Enter DNS Server (e.g., 1.1.1.1)" "1.1.1.1"); then
                STEP=4
                continue
            fi
            STEP=6
            ;;
    esac
done

# Detected here (not inside the gauge pipe block below) so it survives into the final
# access-URL message: the gauge block runs in a subshell because it's piped to whiptail.
INTERFACE=$(ip -o link show | awk -F': ' '{print $2}' | grep -vx lo | head -n1 || true)
[ -z "$INTERFACE" ] && INTERFACE="eth0"

# Main Installation Logic wrapped in progress bar
{
    update_progress 1 "Preparing the disks..."
    for disk in $TARGET_DISKS; do
        disk_path="/dev/$disk"
        parted -s "$disk_path" mklabel gpt >> "$INSTALL_LOG" 2>&1
        parted -s "$disk_path" mkpart primary fat32 1MiB 512MiB >> "$INSTALL_LOG" 2>&1
        parted -s "$disk_path" set 1 esp on >> "$INSTALL_LOG" 2>&1
        parted -s "$disk_path" mkpart primary btrfs 512MiB 100% >> "$INSTALL_LOG" 2>&1
        # Legacy BIOS boot from a GPT disk: GRUB needs its own small partition in the gap before
        # the first one. Created last, so EFI stays partition 1 and the system partition 2.
        parted -s "$disk_path" mkpart biosboot 34s 2047s >> "$INSTALL_LOG" 2>&1
        parted -s "$disk_path" set 3 bios_grub on >> "$INSTALL_LOG" 2>&1
        partprobe "$disk_path" >> "$INSTALL_LOG" 2>&1 || true
    done
    sleep 2

    update_progress 3 "Formatting the disks..."
    read -ra DISK_ARRAY <<< "$TARGET_DISKS"
    if [ "$INSTALL_MODE" == "SINGLE" ]; then
        disk=${DISK_ARRAY[0]}
        if [[ "$disk" == *"nvme"* ]]; then
            EFI_PART="/dev/${disk}p1"
            ROOT_PART="/dev/${disk}p2"
        else
            EFI_PART="/dev/${disk}1"
            ROOT_PART="/dev/${disk}2"
        fi
        mkfs.fat -F32 "$EFI_PART" >> "$INSTALL_LOG" 2>&1
        mkfs.btrfs -f "$ROOT_PART" >> "$INSTALL_LOG" 2>&1
        mount "$ROOT_PART" /mnt >> "$INSTALL_LOG" 2>&1
        btrfs subvolume create /mnt/@ >> "$INSTALL_LOG" 2>&1
        btrfs subvolume create /mnt/system-snapshots >> "$INSTALL_LOG" 2>&1
        umount /mnt >> "$INSTALL_LOG" 2>&1
        mount -o subvol=@ "$ROOT_PART" /mnt >> "$INSTALL_LOG" 2>&1
    else
        # Mirror mode
        EFI_PARTS=()
        ROOT_PARTS=()
        for disk in "${DISK_ARRAY[@]}"; do
            if [[ "$disk" == *"nvme"* ]]; then
                EFI_PARTS+=("/dev/${disk}p1")
                ROOT_PARTS+=("/dev/${disk}p2")
            else
                EFI_PARTS+=("/dev/${disk}1")
                ROOT_PARTS+=("/dev/${disk}2")
            fi
        done
        
        for efi in "${EFI_PARTS[@]}"; do
            mkfs.fat -F32 "$efi" >> "$INSTALL_LOG" 2>&1
        done
        
        # Create Btrfs RAID1
        mkfs.btrfs -f -d raid1 -m raid1 "${ROOT_PARTS[@]}" >> "$INSTALL_LOG" 2>&1
        mount "${ROOT_PARTS[0]}" /mnt >> "$INSTALL_LOG" 2>&1

        # Safety net: verify the filesystem actually came up as raid1 data+metadata.
        # If mkfs ever fell back to "single" (e.g. older btrfs-progs ignoring -d/-m on
        # some block layouts), force a real conversion now rather than silently leaving
        # a 2-disk system install with no redundancy.
        usage_out=$(btrfs filesystem usage /mnt 2>>"$INSTALL_LOG")
        if ! echo "$usage_out" | grep -qi "RAID1"; then
            echo "[$(date +%T)] WARNING: btrfs did not report raid1 after mkfs, forcing balance convert to raid1." >> "$INSTALL_LOG"
            btrfs balance start -dconvert=raid1 -mconvert=raid1 -f /mnt >> "$INSTALL_LOG" 2>&1
        fi

        btrfs subvolume create /mnt/@ >> "$INSTALL_LOG" 2>&1
        btrfs subvolume create /mnt/system-snapshots >> "$INSTALL_LOG" 2>&1
        umount /mnt >> "$INSTALL_LOG" 2>&1
        mount -o subvol=@ "${ROOT_PARTS[0]}" /mnt >> "$INSTALL_LOG" 2>&1
        EFI_PART=${EFI_PARTS[0]} # Use first EFI partition for initial mount
    fi

    update_progress 5 "Looking at the installer medium..."
    USE_IMAGE=no
    if root_image_usable; then
        USE_IMAGE=yes
        update_progress 6 "Unpacking AlvaOS..."
        unpack_with_progress 6 30
    else
        update_progress 5 "Checking the internet connection..."
        if ! wait_for_network 90; then
            echo "[$(date +%T)] Network preflight failed: no default route or DNS resolution for deb.debian.org." >> "$INSTALL_LOG"
            exit 1
        fi

        update_progress 6 "Downloading the base system..."
        debootstrap_with_progress 6 30 --arch=amd64 trixie /mnt http://deb.debian.org/debian
    fi

    mkdir -p /mnt/boot/efi
    mount "$EFI_PART" /mnt/boot/efi >> "$INSTALL_LOG" 2>&1

    update_progress 30 "Configuring the system..."
    echo "alvaos" > /mnt/etc/hostname
    cat > /mnt/etc/hosts << HOSTS_EOF
127.0.0.1   localhost
127.0.1.1   alvaos
::1         localhost ip6-localhost ip6-loopback
HOSTS_EOF

    update_progress 31 "Configuring the network..."
    mkdir -p /mnt/etc/NetworkManager
    cat > /mnt/etc/NetworkManager/NetworkManager.conf << 'NMCONF_EOF'
[main]
plugins=ifupdown,keyfile

[ifupdown]
managed=true
NMCONF_EOF

    cat > /mnt/etc/network/interfaces << NET_EOF
auto lo
iface lo inet loopback
NET_EOF

    NM_CONN_DIR=/mnt/etc/NetworkManager/system-connections
    mkdir -p "$NM_CONN_DIR"
    chmod 700 "$NM_CONN_DIR"
    CONN_UUID=$(cat /proc/sys/kernel/random/uuid)

    if [ "$NET_MODE" == "STATIC" ]; then
        PREFIX=$(netmask_to_prefix "$STATIC_NETMASK")
        [ -z "$PREFIX" ] && PREFIX="24"
        cat > "$NM_CONN_DIR/alvaos.nmconnection" << NM_EOF
[connection]
id=alvaos
uuid=$CONN_UUID
type=ethernet
interface-name=$INTERFACE
autoconnect=true

[ipv4]
method=manual
addresses1=$STATIC_IP/$PREFIX,$STATIC_GW
dns=$STATIC_DNS;
dns-search=

[ipv6]
method=ignore
NM_EOF
    else
        cat > "$NM_CONN_DIR/alvaos.nmconnection" << NM_EOF
[connection]
id=alvaos
uuid=$CONN_UUID
type=ethernet
interface-name=$INTERFACE
autoconnect=true

[ipv4]
method=auto
dhcp-hostname=alvaos

[ipv6]
method=ignore
NM_EOF
    fi
    chmod 600 "$NM_CONN_DIR/alvaos.nmconnection"

    # Show the live IP address on the console login screen (every boot), not just a
    # one-time install-time snapshot. agetty resolves \4/\6 at the moment the login
    # prompt is rendered, so this always reflects the IP actually in use post-boot,
    # which matters most for DHCP where the installer-time IP can differ from later boots.
    if ! grep -q "AlvaOS network" /mnt/etc/issue 2>/dev/null; then
        {
            echo ""
            echo "AlvaOS network: \\4{$INTERFACE} (web UI: http://\\4{$INTERFACE}:8080)"
        } >> /mnt/etc/issue
    fi

    update_progress 32 "Configuring package sources..."
    cat > /mnt/etc/apt/sources.list << SOURCES_EOF
deb http://deb.debian.org/debian trixie main contrib non-free non-free-firmware
deb http://deb.debian.org/debian trixie-updates main contrib non-free non-free-firmware
deb http://security.debian.org/debian-security trixie-security main contrib non-free non-free-firmware
SOURCES_EOF

    # Install-time speed-ups, removed again in the cleanup step:
    # - dpkg normally fsyncs every file it unpacks. On btrfs (and on slow USB or spinning
    #   disks) that made the package step take many minutes. A crash during installation
    #   means reinstalling anyway, so skip the fsyncs; everything is synced before reboot.
    # - Skip the translated package descriptions (several MB nobody reads on a NAS).
    mkdir -p /mnt/etc/dpkg/dpkg.cfg.d /mnt/etc/apt/apt.conf.d
    echo "force-unsafe-io" > /mnt/etc/dpkg/dpkg.cfg.d/zz-alvaos-installer
    cat > /mnt/etc/apt/apt.conf.d/99zz-alvaos-installer << 'APTCONF_EOF'
Acquire::Languages "none";
Acquire::Retries "3";
APTCONF_EOF

    update_progress 33 "Configuring the disks..."
    # findmnt on btrfs returns e.g. "/dev/sda2[/@]" — strip bracket notation and take first line
    ROOT_SOURCE=$(findmnt -n -o SOURCE /mnt | head -n1 | sed 's/\[.*\]//')
    ROOT_UUID=""
    if [ -n "$ROOT_SOURCE" ]; then
        ROOT_UUID=$(blkid -s UUID -o value "$ROOT_SOURCE" 2>/dev/null | head -n1 || true)
    fi
    # Fallback: if UUID is empty, use the device path directly
    if [ -n "$ROOT_UUID" ]; then
        ROOT_ID="UUID=$ROOT_UUID"
    else
        ROOT_ID="$ROOT_SOURCE"
        echo "[$(date +%T)] WARNING: Could not detect UUID for $ROOT_SOURCE, using device path" >> "$INSTALL_LOG"
    fi
    cat > /mnt/etc/fstab << FSTAB_EOF
$ROOT_ID  /          btrfs  defaults,subvol=@  0  1
$ROOT_ID  /var/lib/alvaos/system-snapshots  btrfs  defaults,subvol=system-snapshots,nofail  0  2
FSTAB_EOF
    
    # The EFI partition in fstab. In a mirror the other disk's partition gets the
    # same boot loader (alvaos-boot); nofail: a dead disk must not stop the start.
    BOOT_UUID=$(blkid -s UUID -o value "$EFI_PART")
    echo "UUID=$BOOT_UUID  /boot/efi  vfat  umask=0077,nofail,x-systemd.device-timeout=30s  0  2" >> /mnt/etc/fstab

    update_progress 34 "Preparing the package installation..."
    mount --rbind /dev /mnt/dev >> "$INSTALL_LOG" 2>&1
    mount --make-rslave /mnt/dev >> "$INSTALL_LOG" 2>&1
    mount --rbind /sys /mnt/sys >> "$INSTALL_LOG" 2>&1
    mount --make-rslave /mnt/sys >> "$INSTALL_LOG" 2>&1
    mount -t proc proc /mnt/proc >> "$INSTALL_LOG" 2>&1

    if [ "$USE_IMAGE" = yes ]; then
        set_gauge 70 "Preparing this machine..."
        new_machine_identity
        # Everything is there but the one package for this machine's firmware.
        if [ -d /sys/firmware/efi ]; then BOOT_PACKAGE=grub-efi-amd64; else BOOT_PACKAGE=grub-pc; fi
        chroot /mnt env DEBIAN_FRONTEND=noninteractive sh -c "dpkg -i /var/cache/alvaos-boot/${BOOT_PACKAGE}_*.deb" >> "$INSTALL_LOG" 2>&1
        rm -rf /mnt/var/cache/alvaos-boot
    else
        # The bootloader packages go into the same apt run as everything else: one download,
        # one dependency calculation and one round of dpkg triggers (initramfs, grub) instead of two.
        if [ -d /sys/firmware/efi ]; then
            BOOT_PACKAGES="grub-efi-amd64 efibootmgr"
        else
            BOOT_PACKAGES="grub-pc"
        fi

        update_progress 35 "Looking for packages..."
        cp -L /etc/resolv.conf /mnt/etc/resolv.conf >> "$INSTALL_LOG" 2>&1 || true
        chroot /mnt apt-get -o Acquire::Retries=3 update >> "$INSTALL_LOG" 2>&1

        update_progress 37 "Downloading packages..."
        # Both are word lists on purpose.
        # shellcheck disable=SC2046,SC2086
        apt_with_progress 37 84 install -y \
            -o Acquire::Retries=3 \
            -o Dpkg::Options::="--force-confdef" -o Dpkg::Options::="--force-confold" \
            $(grep -v '^#' "$PACKAGE_LIST") \
            $BOOT_PACKAGES
    fi

    update_progress 84 "Installing the boot loader..."
    if [ -d /sys/firmware/efi ]; then
        # To the first disk only; alvaos-boot (below) copies it to the second one.
        chroot /mnt grub-install --target=x86_64-efi --efi-directory=/boot/efi --bootloader-id=AlvaOS --recheck --removable >> "$INSTALL_LOG" 2>&1
        # Also register a real NVRAM boot entry (not just the removable fallback path),
        # so we can point the firmware at it directly below instead of relying on BootOrder.
        chroot /mnt grub-install --target=x86_64-efi --efi-directory=/boot/efi --bootloader-id=AlvaOS --recheck >> "$INSTALL_LOG" 2>&1 || true

        # Force the very next boot to the installed system regardless of current BootOrder
        # (the USB installer is often listed first). This lets EFI users just reboot and
        # remove the stick whenever convenient instead of shutting down and restarting by hand.
        ALVAOS_BOOTNUM=$(chroot /mnt efibootmgr 2>/dev/null | grep -m1 "AlvaOS" | sed -n 's/^Boot\([0-9A-Fa-f]\{4\}\).*/\1/p' || true)
        if [ -n "$ALVAOS_BOOTNUM" ] && chroot /mnt efibootmgr --bootnext "$ALVAOS_BOOTNUM" >> "$INSTALL_LOG" 2>&1; then
            touch "$BOOTNEXT_FLAG"
        fi
    else
        for disk in $TARGET_DISKS; do
            chroot /mnt grub-install --target=i386-pc "/dev/$disk" >> "$INSTALL_LOG" 2>&1
        done
    fi
    # Build the initramfs once more now that every package is configured, so it can mount the
    # btrfs root (also RAID1) whatever order apt used. update-grub must come after it.
    set_gauge 87 "Preparing the first start..."
    if ls /mnt/boot/initrd.img-* >/dev/null 2>&1; then
        chroot /mnt update-initramfs -u -k all >> "$INSTALL_LOG" 2>&1
    else
        chroot /mnt update-initramfs -c -k all >> "$INSTALL_LOG" 2>&1
    fi
    set_gauge 89 "Writing the boot menu..."
    chroot /mnt update-grub >> "$INSTALL_LOG" 2>&1
    # The second disk's boot loader, the AlvaOS menu with its restore entries and
    # the starting with a missing disk. A problem here leaves the plain Debian boot.
    mkdir -p /mnt/opt/alvaos
    cp -r /opt/alvaos/boot /mnt/opt/alvaos/boot
    chroot /mnt env INSTALLING=1 /opt/alvaos/boot/alvaos-boot setup >> "$INSTALL_LOG" 2>&1 || true

    update_progress 90 "Securing the system..."
    RANDOM_PASS=$(head -c 32 /dev/urandom | base64 | tr -d '/+=' | head -c 24)
    echo "root:${RANDOM_PASS}" | chroot /mnt chpasswd >> "$INSTALL_LOG" 2>&1

    update_progress 91 "Copying AlvaOS..."
    mkdir -p /mnt/opt/alvaos/{bin,webui} /mnt/etc/alvaos /mnt/var/lib/alvaos /mnt/var/lib/alvaos/system-snapshots /mnt/var/log/alvaos /mnt/opt/alvaos/scripts

    # Copy backend
    if [ -d "/opt/alvaos/backend" ]; then
        cp /opt/alvaos/backend/*.py /mnt/opt/alvaos/bin/ 2>/dev/null || true
        chmod +x /mnt/opt/alvaos/bin/*.py 2>/dev/null || true
        cp /opt/alvaos/backend/alvaos-priv /mnt/opt/alvaos/bin/alvaos-priv
        chmod 755 /mnt/opt/alvaos/bin/alvaos-priv
    fi
    if [ -d "/opt/alvaos/keys" ]; then
        mkdir -p /mnt/opt/alvaos/keys
        cp /opt/alvaos/keys/* /mnt/opt/alvaos/keys/
    fi

    # Copy scripts
    if [ -d "/opt/alvaos/scripts" ]; then
        cp /opt/alvaos/scripts/update_checker.sh /mnt/opt/alvaos/scripts/ 2>/dev/null || true
        cp /opt/alvaos/scripts/apply_update.sh /mnt/opt/alvaos/scripts/ 2>/dev/null || true
        cp /opt/alvaos/scripts/setup_sudoers.sh /mnt/opt/alvaos/scripts/ 2>/dev/null || true
        cp /opt/alvaos/scripts/sudoers.alvaos /mnt/opt/alvaos/scripts/ 2>/dev/null || true
        chmod +x /mnt/opt/alvaos/scripts/*.sh 2>/dev/null || true
        for unit in alvaos-update-checker.service alvaos-update-checker.timer alvaos-watchdog.service alvaos-watchdog.timer alvaos-files.service alvaos-link.service alvaos-vm@.service; do
            [ -f "/opt/alvaos/scripts/${unit}" ] && cp "/opt/alvaos/scripts/${unit}" /mnt/etc/systemd/system/
        done
    fi

    # AlvaOS Link: the iroh library next to the code
    [ -d "/opt/alvaos/vendor" ] && { mkdir -p /mnt/opt/alvaos/vendor; cp -r /opt/alvaos/vendor/* /mnt/opt/alvaos/vendor/; }

    # Copy frontend
    [ -d "/opt/alvaos/webui" ] && cp -r /opt/alvaos/webui/* /mnt/opt/alvaos/webui/
    [ -f "/opt/alvaos/VERSION" ] && cp /opt/alvaos/VERSION /mnt/etc/alvaos/VERSION
    if [ -d "/opt/alvaos/apps" ]; then
        mkdir -p /mnt/opt/alvaos/apps
        cp -r /opt/alvaos/apps/* /mnt/opt/alvaos/apps/ 2>/dev/null || true
    fi

    update_progress 94 "Setting up services..."
    cat > /mnt/etc/systemd/system/alvaos.service << SERVICE_EOF
[Unit]
Description=AlvaOS Web Interface
After=network.target

[Service]
Type=simple
User=alvaos
Group=alvaos
WorkingDirectory=/opt/alvaos/bin
ExecStart=/usr/bin/python3 /opt/alvaos/bin/alvaos-backend.py
Restart=always
RestartSec=10
Environment="PYTHONUNBUFFERED=1"

[Install]
WantedBy=multi-user.target
SERVICE_EOF

    # Sudoers
    mkdir -p /mnt/etc/sudoers.d
    SUDOERS_SOURCE=""
    for candidate in \
        "/opt/alvaos/scripts/sudoers.alvaos" \
        "$SCRIPT_DIR/scripts/sudoers.alvaos" \
        "$SCRIPT_DIR/../scripts/sudoers.alvaos"; do
        if [ -f "$candidate" ]; then
            SUDOERS_SOURCE="$candidate"
            break
        fi
    done

    if [ -z "$SUDOERS_SOURCE" ]; then
        msg "Sudoers template not found (scripts/sudoers.alvaos)."
        exit 1
    fi

    cp "$SUDOERS_SOURCE" /mnt/etc/sudoers.d/alvaos
    chown root:root /mnt/etc/sudoers.d/alvaos
    chmod 440 /mnt/etc/sudoers.d/alvaos
    chroot /mnt visudo -c -f /etc/sudoers.d/alvaos >> "$INSTALL_LOG" 2>&1 || {
        msg "Sudoers validation failed for /etc/sudoers.d/alvaos"
        exit 1
    }

    # Load the WireGuard module on the host at boot so VPN apps work without
    # the SYS_MODULE capability (which would let a container load kernel code).
    mkdir -p /mnt/etc/modules-load.d
    echo wireguard > /mnt/etc/modules-load.d/alvaos-wireguard.conf
    # Buddy Backup attaches the encrypted vault on a buddy as a network block device.
    echo nbd > /mnt/etc/modules-load.d/alvaos-nbd.conf
    mkdir -p /mnt/etc/modprobe.d
    echo "options nbd nbds_max=16 max_part=0" > /mnt/etc/modprobe.d/alvaos-nbd.conf

    # SSH Security
    mkdir -p /mnt/etc/ssh/sshd_config.d
    cat > /mnt/etc/ssh/sshd_config.d/00-alvaos-security.conf << 'SSH_EOF'
PermitRootLogin no
PasswordAuthentication yes
PermitEmptyPasswords no
SSH_EOF

    update_progress 96 "Finishing..."
    chroot /mnt useradd -r -s /usr/sbin/nologin -d /var/lib/alvaos -M alvaos >> "$INSTALL_LOG" 2>&1 || true
    # Virtual machines run as their own account (backend/vm_ops.py)
    chroot /mnt useradd -r -g alvaos -s /usr/sbin/nologin -d /nonexistent -M alvaos-vm >> "$INSTALL_LOG" 2>&1 || true
    mkdir -p /mnt/var/lib/alvaos/compose /mnt/var/lib/alvaos/updates
    # Code stays root-owned: parts of it (watchdog, update script, privilege
    # helper) run as root. Only state, logs and config belong to the service.
    chroot /mnt chown -R root:root /opt/alvaos >> "$INSTALL_LOG" 2>&1
    chroot /mnt chmod -R go-w /opt/alvaos >> "$INSTALL_LOG" 2>&1
    chroot /mnt chown -R alvaos:alvaos /var/lib/alvaos /var/log/alvaos >> "$INSTALL_LOG" 2>&1
    chroot /mnt chown -R root:root /etc/alvaos >> "$INSTALL_LOG" 2>&1
    
    # Version file
    INSTALLED_VERSION="$(cat /opt/alvaos/VERSION 2>/dev/null || true)"
    cat > /mnt/etc/alvaos/version.json << VERSION_EOF
{
  "alvaos_version": "$(json_escape "${INSTALLED_VERSION:-unknown}")",
  "build_date": "$(date +%Y-%m-%d)",
  "installer_version": "$(json_escape "${INSTALLED_VERSION:-unknown}")"
}
VERSION_EOF

    # Enable services
    chroot /mnt systemctl enable alvaos.service >> "$INSTALL_LOG" 2>&1 || true
    [ -f "/mnt/etc/systemd/system/alvaos-update-checker.timer" ] && chroot /mnt systemctl enable alvaos-update-checker.timer >> "$INSTALL_LOG" 2>&1 || true
    [ -f "/mnt/etc/systemd/system/alvaos-watchdog.timer" ] && chroot /mnt systemctl enable alvaos-watchdog.timer >> "$INSTALL_LOG" 2>&1 || true
    [ -f "/mnt/etc/systemd/system/alvaos-link.service" ] && chroot /mnt systemctl enable alvaos-link.service >> "$INSTALL_LOG" 2>&1 || true
    chroot /mnt systemctl enable NetworkManager >> "$INSTALL_LOG" 2>&1 || true

    update_progress 98 "Cleaning up..."
    chroot /mnt apt-get clean >> "$INSTALL_LOG" 2>&1
    rm -f /mnt/etc/dpkg/dpkg.cfg.d/zz-alvaos-installer /mnt/etc/apt/apt.conf.d/99zz-alvaos-installer
    # dpkg skipped its fsyncs above: write everything to disk before unmounting.
    sync
    umount -l /mnt/sys /mnt/proc /mnt/dev/pts /mnt/dev /mnt/boot/efi /mnt >> "$INSTALL_LOG" 2>&1 || true

    echo "100"
} | whiptail --title "Installing AlvaOS" --gauge "Getting ready..." 8 70 0

# Final message: short, and only what to do next.
if [ "$NET_MODE" == "STATIC" ]; then
    ACCESS_LINE="Then, on a computer or phone in the same network, open:\n\n    http://$STATIC_IP:8080  (or http://alvaos.local:8080)"
else
    ACCESS_LINE="Then, on a computer or phone in the same network, open:\n\n    http://alvaos.local:8080\n\nIf that does not work, use the address the NAS shows on its screen after starting."
fi

if [ -f "$BOOTNEXT_FLAG" ]; then
    # EFI firmware was told to boot straight into AlvaOS next, regardless of BootOrder, so it's
    # safe to reboot immediately. The USB stick can be removed any time, before or after.
    whiptail --title "AlvaOS is installed" --msgbox "All done! AlvaOS is installed.\n\nPress Enter and the NAS restarts. Remove the USB stick once it has restarted.\n\n$ACCESS_LINE" 16 70
    reboot
else
    # Legacy BIOS (or EFI bootnext could not be set): we can't reliably control boot order from
    # software, so shut down instead of reboot to give an unambiguous point to pull the USB stick.
    whiptail --title "AlvaOS is installed" --msgbox "All done! AlvaOS is installed.\n\nPress Enter and the NAS switches off. Remove the USB stick, then switch the NAS back on.\n\n$ACCESS_LINE" 16 70
    shutdown -h now
fi
