#!/usr/bin/env bash
# Prepares an empty disk for the editor: a file system, a folder under /mnt/remppeg and a line in
# /etc/fstab so that it is mounted again after a reboot. It then shows up on the page of disks.
#
#   sudo deploy/add-disk.sh /dev/sdb data1
#
# Only a disk with nothing on it is taken. For one that already has a file system, mount it under
# /mnt/remppeg/<name> yourself and give the folder to the user of the containers (chown 1000:1000).
set -euo pipefail

fail() { echo "add-disk: $1" >&2; exit 1; }

main() {
  local device=${1:-} name=${2:-} root=${DISKS_DIR:-/mnt/remppeg}
  [[ $# -eq 2 ]] || fail "usage: add-disk.sh <device> <name>"
  [[ $EUID -eq 0 ]] || fail "run it with sudo"
  [[ -b $device ]] || fail "$device is not a disk; lsblk lists them"
  [[ $name =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$ ]] || fail "the name is letters, digits, - and _"
  # Anything already on it means that it is not ours to format.
  [[ -z $(lsblk -nro MOUNTPOINT "$device" | tr -d '[:space:]') ]] || fail "$device is in use"
  [[ $(lsblk -nro NAME "$device" | wc -l) -eq 1 ]] || fail "$device has partitions"
  if blkid -p "$device" >/dev/null 2>&1; then
    fail "$device already holds data; it is not formatted"
  fi
  local folder=$root/$name
  [[ ! -e $folder || -z $(ls -A "$folder") ]] || fail "$folder is not empty"

  mkfs.ext4 -q -L "remppeg-${name:0:8}" "$device"
  mkdir -p "$folder"
  # nofail: a server must still start when the disk is gone.
  echo "UUID=$(blkid -s UUID -o value "$device") $folder ext4 defaults,nofail 0 2" >>/etc/fstab
  systemctl daemon-reload
  mount "$folder"
  chown 1000:1000 "$folder"
  echo "Done: $folder. Now connect the disk «$name» on the page of disks in the editor."
}

main "$@"
