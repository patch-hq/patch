#!/usr/bin/env bash
# The .deb files a run on main downloaded, and the signed index they came from, so a later run needs no
# mirror. They come out of a cache, so nothing in them is believed: `install` makes apt's own checks
# again, starting from the Ubuntu key on the runner image.
#   kept-debs.sh keep <dir>     put apt's index beside the files in <dir>, and check the set
#   kept-debs.sh install <dir>  check the set, and install it
set -euo pipefail
shopt -s nullglob
export LC_ALL=C # sort and join have to agree

dir=$2
index=$dir/index
keyring=${UBUNTU_KEYRING:-/usr/share/keyrings/ubuntu-archive-keyring.gpg}

check() {
  local work release packages debs
  work=$(mktemp -d)
  # Ubuntu's signature on each release file. Only the text it covers is used from here.
  release=("$index"/*_InRelease)
  [ ${#release[@]} -gt 0 ] || { echo "::error::kept packages: no signed release file"; return 1; }
  for f in "${release[@]}"; do
    gpgv --quiet --keyring "$keyring" \
      --output "$work/$(basename "$f")" "$f" || { echo "::error::kept packages: bad signature on $(basename "$f")"; return 1; }
  done
  cat "$work"/*_InRelease | awk '/^[A-Za-z0-9-]+:/ { on = ($1 == "SHA256:") } on && NF == 3 { print $1 }' | sort -u > "$work/signed"
  # Each package list is one a release file names, and each .deb is one a package list names.
  packages=("$index"/*_Packages)
  debs=("$dir"/*.deb)
  [ ${#packages[@]} -gt 0 ] && [ ${#debs[@]} -gt 0 ] || { echo "::error::kept packages: the set is empty"; return 1; }
  sha256sum "${packages[@]}" | sort > "$work/packages"
  unnamed "$work/packages" "$work/signed" || return 1
  cat "${packages[@]}" | awk '$1 == "SHA256:" { print $2 }' | sort -u > "$work/listed"
  sha256sum "${debs[@]}" | sort > "$work/debs"
  unnamed "$work/debs" "$work/listed" || return 1
  echo "kept packages: ${#debs[@]} files, all signed for by Ubuntu"
}

# Fails, naming them, when files in the first list have a checksum the second does not.
unnamed() {
  local strange
  strange=$(join -v 1 "$1" "$2")
  [ -z "$strange" ] || { echo "::error::kept packages: not Ubuntu's: $strange"; return 1; }
}

case $1 in
  keep)
    mkdir -p "$index"
    # Only Ubuntu's: the runner image has other sources too, signed with keys of their own.
    for f in /var/lib/apt/lists/*_InRelease; do
      gpgv --quiet --keyring "$keyring" "$f" 2>/dev/null || continue
      cp "$f" "${f%_InRelease}"_*_Packages "$index/"
    done
    check
    ;;
  install)
    check
    sudo DEBIAN_FRONTEND=noninteractive dpkg -i "$dir"/*.deb
    ;;
  *) echo "usage: kept-debs.sh keep|install <dir>" >&2; exit 2 ;;
esac
