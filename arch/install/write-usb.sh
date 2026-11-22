#!/bin/bash
# Write an Arch Linux installer USB, with an optional ext4 sidecar partition
# containing the install scripts from this directory and (optionally) SSH keys.

set -euo pipefail

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

info()  { echo -e "${GREEN}[INFO]${NC} $1"; }
warn()  { echo -e "${YELLOW}[WARN]${NC} $1"; }
error() { echo -e "${RED}[ERROR]${NC} $1" >&2; exit 1; }

prompt() {
	local message="$1"
	local response
	echo -en "${YELLOW}[PROMPT]${NC} $message " >&2
	read -r response
	echo "$response"
}

prompt_confirm() {
	local message="$1"
	local response
	while true; do
		echo -en "${YELLOW}[CONFIRM]${NC} $message (y/n): " >&2
		read -r response
		case "$response" in
		[yY] | [yY][eE][sS]) return 0 ;;
		[nN] | [nN][oO]) return 1 ;;
		*) echo "Please answer yes or no." >&2 ;;
		esac
	done
}

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
ARCH_MIRROR="https://fastly.mirror.pkgbuild.com/iso/latest"
MOUNT_POINT=""

cleanup() {
	if [[ -n "$MOUNT_POINT" && -d "$MOUNT_POINT" ]]; then
		if mountpoint -q "$MOUNT_POINT" 2>/dev/null; then
			umount "$MOUNT_POINT" 2>/dev/null || true
		fi
		rmdir "$MOUNT_POINT" 2>/dev/null || true
	fi
}
trap cleanup EXIT

# ---------- Sanity checks ----------

if [[ "$EUID" -ne 0 ]]; then
	error "This script must be run as root (use sudo)."
fi

REAL_USER="${SUDO_USER:-$USER}"
REAL_HOME=$(getent passwd "$REAL_USER" | cut -d: -f6)
[[ -d "$REAL_HOME" ]] || error "Could not resolve home directory for user $REAL_USER"
ISO_CACHE_DIR="${REAL_HOME}/Downloads"

for tool in lsblk sfdisk blockdev mkfs.ext4 dd curl partprobe findmnt awk; do
	command -v "$tool" >/dev/null 2>&1 || error "Required tool not found: $tool"
done

# ---------- Locate ISO ----------

find_local_iso() {
	[[ -d "$ISO_CACHE_DIR" ]] || return 0
	find "$ISO_CACHE_DIR" -maxdepth 1 -type f -name 'archlinux-*-x86_64.iso' -printf '%T@ %p\n' 2>/dev/null |
		sort -nr | head -n1 | cut -d' ' -f2-
}

download_iso() {
	mkdir -p "$ISO_CACHE_DIR"
	chown "$REAL_USER:" "$ISO_CACHE_DIR" 2>/dev/null || true

	info "Looking up latest Arch ISO filename..." >&2
	local filename
	filename=$(curl -fsSL "$ARCH_MIRROR/" | grep -oE 'archlinux-[0-9.]+-x86_64\.iso' | head -n1)
	[[ -n "$filename" ]] || error "Could not determine latest Arch ISO filename from $ARCH_MIRROR"

	local target="$ISO_CACHE_DIR/$filename"
	info "Downloading $filename ..." >&2
	sudo -u "$REAL_USER" curl -fL --progress-bar -o "$target" "$ARCH_MIRROR/$filename" >&2

	info "Fetching signature ..." >&2
	if sudo -u "$REAL_USER" curl -fsSL -o "$target.sig" "$ARCH_MIRROR/$filename.sig"; then
		if command -v gpg >/dev/null 2>&1; then
			info "Verifying signature ..." >&2
			if sudo -u "$REAL_USER" gpg --auto-key-locate clear,wkd,dane,keyserver \
				--verify "$target.sig" "$target" >&2 2>&1; then
				info "Signature verified." >&2
			else
				warn "Signature verification failed or signer untrusted; continuing anyway." >&2
			fi
		else
			warn "gpg not installed; skipping signature verification." >&2
		fi
	else
		warn "Could not fetch signature; skipping verification." >&2
	fi

	echo "$target"
}

info "Looking for an Arch ISO in $ISO_CACHE_DIR ..."
ISO_PATH=$(find_local_iso || true)
if [[ -n "$ISO_PATH" ]]; then
	info "Found: $ISO_PATH"
	LATEST_NAME=$(curl -fsSL --max-time 10 "$ARCH_MIRROR/" 2>/dev/null |
		grep -oE 'archlinux-[0-9.]+-x86_64\.iso' | head -n1 || true)
	if [[ -z "$LATEST_NAME" ]]; then
		warn "Could not check the mirror for a newer ISO (offline?)."
	elif [[ "$(basename "$ISO_PATH")" != "$LATEST_NAME" ]]; then
		warn "Local ISO is out of date — latest is $LATEST_NAME."
	else
		info "Local ISO is the latest release."
	fi
	if ! prompt_confirm "Use this ISO?"; then
		ISO_PATH=$(download_iso)
	fi
else
	info "No local ISO found."
	ISO_PATH=$(download_iso)
fi
[[ -f "$ISO_PATH" ]] || error "ISO not found: $ISO_PATH"

# ---------- Device selection ----------

list_usb_disks() {
	lsblk -dn -o NAME,TRAN,RM,TYPE |
		awk '$2=="usb" && $3=="1" && $4=="disk" {print $1}'
}

describe_device() {
	local name="$1"
	local size model vendor
	size=$(lsblk -dn -o SIZE "/dev/$name" | tr -d ' ')
	model=$(lsblk -dn -o MODEL "/dev/$name" | sed 's/[[:space:]]\+$//')
	vendor=$(lsblk -dn -o VENDOR "/dev/$name" | sed 's/[[:space:]]\+$//')
	printf "%-8s %-10s %-20s %s" "$name" "$size" "${vendor:-?}" "${model:-?}"
}

mapfile -t USB_DISKS < <(list_usb_disks)
if [[ ${#USB_DISKS[@]} -eq 0 ]]; then
	error "No removable USB disks found. Plug one in and try again."
fi

info "Available USB disks:"
echo
printf "  %-4s %-8s %-10s %-20s %s\n" "#" "NAME" "SIZE" "VENDOR" "MODEL"
echo "  ----------------------------------------------------------------------"
for i in "${!USB_DISKS[@]}"; do
	printf "  [%d]  %s\n" "$((i + 1))" "$(describe_device "${USB_DISKS[$i]}")"
done
echo

SEL=""
while true; do
	SEL=$(prompt "Select device by number (1-${#USB_DISKS[@]}):")
	if [[ "$SEL" =~ ^[0-9]+$ ]] && ((SEL >= 1 && SEL <= ${#USB_DISKS[@]})); then
		break
	fi
	warn "Invalid selection."
done

DEV_NAME="${USB_DISKS[$((SEL - 1))]}"
DEV_PATH="/dev/$DEV_NAME"
[[ -b "$DEV_PATH" ]] || error "Device $DEV_PATH does not exist."

# Refuse to write to the disk hosting /
ROOT_DEV=$(findmnt -n -o SOURCE / | sed -E 's/p?[0-9]+$//')
if [[ "$ROOT_DEV" == "$DEV_PATH" ]]; then
	error "$DEV_PATH appears to host the running root filesystem. Refusing."
fi

# ---------- Double-check ----------

echo
warn "About to ERASE this device — all data will be lost:"
echo
lsblk "$DEV_PATH"
echo
warn "Type the device name (without /dev/) to confirm: ${DEV_NAME}"
TYPED=$(prompt "Type to confirm:")
if [[ "$TYPED" != "$DEV_NAME" ]]; then
	error "Confirmation did not match. Aborting."
fi

# ---------- Unmount any existing partitions ----------

info "Unmounting any mounted partitions on $DEV_PATH ..."
while read -r part; do
	[[ -z "$part" || "$part" == "$DEV_NAME" ]] && continue
	umount "/dev/$part" 2>/dev/null || true
done < <(lsblk -ln -o NAME "$DEV_PATH")

# ---------- Write the ISO ----------

info "Writing ISO to $DEV_PATH (this will take several minutes)..."
dd if="$ISO_PATH" of="$DEV_PATH" bs=4M status=progress conv=fsync
sync
info "ISO written."

partprobe "$DEV_PATH" 2>/dev/null || true
sleep 2

# Some desktops auto-mount; unmount again just in case.
while read -r part; do
	[[ -z "$part" || "$part" == "$DEV_NAME" ]] && continue
	umount "/dev/$part" 2>/dev/null || true
done < <(lsblk -ln -o NAME "$DEV_PATH")

# ---------- Sidecar partition ----------

# The Arch hybrid ISO ends up as an MBR (msdos) partition table after dd. Slot 1
# is a type-0 ("Empty") entry covering the ISO data: parted treats that slot as
# free and would overwrite it, while the kernel still exposes it as sdX1. Use
# sfdisk --append, which takes the next truly unused slot, and find the new
# partition by its start sector rather than by diffing device names.

# Prints "<node> <start> <size>" for each partition in the table.
list_partitions() {
	sfdisk -d "$DEV_PATH" 2>/dev/null |
		awk -F'[:,]' '/ : start=/ {
			node=$1; gsub(/ /, "", node); start=""; size=""
			for (i = 2; i <= NF; i++) {
				if ($i ~ /start=/) { start=$i; sub(/.*=/, "", start) }
				if ($i ~ /size=/)  { size=$i;  sub(/.*=/, "", size) }
			}
			print node, start + 0, size + 0
		}'
}

# First MiB-aligned sector after the last existing partition.
next_free_sector() {
	local last_end
	last_end=$(list_partitions | awk '{ e = $2 + $3 - 1; if (e > max) max = e } END { print max + 0 }')
	[[ "$last_end" -gt 0 ]] || error "Could not determine end of existing partitions."
	echo $(( ((last_end + 1) + 2047) / 2048 * 2048 ))
}

# add_partition START END -> prints the new partition's /dev path
add_partition() {
	local start="$1" end="$2" part
	[[ "$end" -gt "$start" ]] || error "No trailing free space for a new partition."
	echo "start=${start}, size=$(( end - start + 1 )), type=83" |
		sfdisk --append --wipe never --wipe-partitions never -q "$DEV_PATH" >&2 ||
		error "sfdisk --append failed."
	partprobe "$DEV_PATH" 2>/dev/null || true
	udevadm settle 2>/dev/null || sleep 2
	part=$(list_partitions | awk -v s="$start" '$2 == s { print $1; exit }')
	[[ -n "$part" ]] || error "New partition starting at sector $start not found in the table."
	[[ -b "$part" ]] || error "Kernel did not create $part (try replugging the drive)."
	echo "$part"
}

DISK_SECTORS=$(blockdev --getsz "$DEV_PATH")
DISK_END=$(( DISK_SECTORS - 34 ))   # leave room for a GPT backup if present

# Live-boot SSH: the Arch ISO already enables sshd and cloud-init, but root has
# no password and no keys, so nobody can log in remotely. A tiny iso9660
# partition labeled CIDATA is picked up by cloud-init's NoCloud datasource at
# boot and installs our public key for root. Reserve space for it at the end.
CIDATA_SECTORS=$(( 16 * 2048 ))   # 16 MiB
ENABLE_LIVE_SSH=false
SSH_PUBKEY_FILE="$SCRIPT_DIR/files/smiller.pub"
if prompt_confirm "Enable SSH into the live ISO on boot (root, key-only, ports 22 + 289)?"; then
	if [[ ! -f "$SSH_PUBKEY_FILE" ]]; then
		SSH_PUBKEY_FILE=$(prompt "Public key file for root login:")
		SSH_PUBKEY_FILE="${SSH_PUBKEY_FILE/#\~/$REAL_HOME}"
	fi
	[[ -f "$SSH_PUBKEY_FILE" ]] || error "Public key not found: $SSH_PUBKEY_FILE"
	command -v bsdtar >/dev/null 2>&1 || error "Required tool not found: bsdtar (libarchive)"
	ENABLE_LIVE_SSH=true
	DISK_END=$(( DISK_END - CIDATA_SECTORS ))
fi

if prompt_confirm "Add a sidecar partition with install scripts (and optionally SSH keys)?"; then
	START_SECTOR=$(next_free_sector)
	info "Creating sidecar partition (ext4, label ARCHSCRIPTS) at sectors ${START_SECTOR}-${DISK_END}..."
	SIDECAR_PATH=$(add_partition "$START_SECTOR" "$DISK_END")

	mkfs.ext4 -F -L ARCHSCRIPTS "$SIDECAR_PATH" >/dev/null

	MOUNT_POINT=$(mktemp -d -t archusb.XXXXXX)
	mount "$SIDECAR_PATH" "$MOUNT_POINT"

	info "Copying install scripts ..."
	mkdir -p "$MOUNT_POINT/install"
	cp "$SCRIPT_DIR/install-arch.sh" "$MOUNT_POINT/install/"
	cp "$SCRIPT_DIR/configure-chroot.sh" "$MOUNT_POINT/install/"
	# Personal user setup (smiller + sshd port 289). Optional: skip silently
	# if absent — install-arch.sh also skips the step when these aren't there.
	if [[ -f "$SCRIPT_DIR/configure-user.sh" ]]; then
		cp "$SCRIPT_DIR/configure-user.sh" "$MOUNT_POINT/install/"
	fi
	if [[ -d "$SCRIPT_DIR/files" ]]; then
		mkdir -p "$MOUNT_POINT/install/files"
		cp -a "$SCRIPT_DIR/files/." "$MOUNT_POINT/install/files/"
	fi
	chmod +x "$MOUNT_POINT/install/"*.sh

	if prompt_confirm "Add SSH keys to the sidecar?"; then
		DEFAULT_KEYS=(
			"$REAL_HOME/.ssh/id_ed25519"
			"$REAL_HOME/.ssh/id_ed25519.pub"
			"$REAL_HOME/.ssh/config"
		)
		info "Defaults: ${DEFAULT_KEYS[*]}"
		FILES_INPUT=$(prompt "Files to copy (space-separated, blank = defaults):")

		if [[ -z "$FILES_INPUT" ]]; then
			files=("${DEFAULT_KEYS[@]}")
		else
			# shellcheck disable=SC2206
			files=($FILES_INPUT)
		fi

		mkdir -p "$MOUNT_POINT/ssh"
		chmod 700 "$MOUNT_POINT/ssh"
		for f in "${files[@]}"; do
			f="${f/#\~/$REAL_HOME}"
			if [[ ! -f "$f" ]]; then
				warn "Skipping (not a file): $f"
				continue
			fi
			base=$(basename "$f")
			cp "$f" "$MOUNT_POINT/ssh/$base"
			if [[ "$base" == *.pub ]]; then
				chmod 644 "$MOUNT_POINT/ssh/$base"
			else
				chmod 600 "$MOUNT_POINT/ssh/$base"
			fi
			info "Copied $base"
		done
	fi

	sync
	info "Sidecar contents:"
	ls -la "$MOUNT_POINT"
	[[ -d "$MOUNT_POINT/install" ]] && ls -la "$MOUNT_POINT/install"
	[[ -d "$MOUNT_POINT/ssh" ]] && ls -la "$MOUNT_POINT/ssh"

	umount "$MOUNT_POINT"
	rmdir "$MOUNT_POINT"
	MOUNT_POINT=""
fi

# ---------- Live-boot SSH (cloud-init NoCloud seed) ----------

if [[ "$ENABLE_LIVE_SSH" == true ]]; then
	CIDATA_DIR=$(mktemp -d -t cidata.XXXXXX)
	CIDATA_IMG=$(mktemp -t cidata.XXXXXX.iso)
	PUBKEY=$(head -n1 "$SSH_PUBKEY_FILE")

	cat >"$CIDATA_DIR/meta-data" <<-EOF
		instance-id: archiso-live-usb
		local-hostname: archiso
	EOF

	# 05- sorts before the ISO's 10-archiso.conf; sshd keeps the first value it
	# reads, so this turns password auth off. Port lines accumulate (22 + 289),
	# so the existing port-289 forward reaches the live ISO too.
	cat >"$CIDATA_DIR/user-data" <<-EOF
		#cloud-config
		disable_root: false
		write_files:
		  - path: /root/.ssh/authorized_keys
		    permissions: '0600'
		    content: |
		      ${PUBKEY}
		  - path: /etc/ssh/sshd_config.d/05-live-usb.conf
		    content: |
		      Port 22
		      Port 289
		      PasswordAuthentication no
		      PermitRootLogin prohibit-password
		runcmd:
		  - [systemctl, restart, sshd]
		  - mkdir -p /root/archscripts && mount -o ro /dev/disk/by-label/ARCHSCRIPTS /root/archscripts || true
	EOF

	# Rock Ridge (on by default) keeps the lowercase user-data/meta-data names.
	bsdtar -C "$CIDATA_DIR" -cf "$CIDATA_IMG" --format iso9660 \
		--options 'iso9660:volume-id=CIDATA' meta-data user-data

	START_SECTOR=$(next_free_sector)
	END_SECTOR=$(( DISK_SECTORS - 34 ))
	info "Creating CIDATA partition (cloud-init seed) at sectors ${START_SECTOR}-${END_SECTOR}..."
	CIDATA_PATH=$(add_partition "$START_SECTOR" "$END_SECTOR")
	dd if="$CIDATA_IMG" of="$CIDATA_PATH" bs=1M conv=fsync status=none
	rm -rf "$CIDATA_DIR" "$CIDATA_IMG"

	blkid -o export "$CIDATA_PATH" | grep -qx 'LABEL=CIDATA' ||
		error "CIDATA partition label check failed on $CIDATA_PATH."
	info "Live SSH enabled for key: $(awk '{print $NF}' <<<"$PUBKEY")"
fi

sync
info "============================================"
info "Done. You can safely remove $DEV_PATH."
info "============================================"
