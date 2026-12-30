#!/bin/sh
# Installs the Blood release that workspace.blood names, for Linux on amd64 or arm64, into DIR.
#   scripts/install-blood.sh DIR
# The hash below is that of the release's own list of hashes, and the list names both archives. To move
# to another Blood, change `toolchain` in workspace.blood and this hash in the same commit:
#   curl -fsSL https://github.com/anomalyco/blood/releases/download/vX.Y.Z/SHA256SUMS.txt | sha256sum
set -eu
LIST_SHA256=52d9e93dadad7a858957e3ec37fc831cbd6251f8b777c04eb5026dcd41285f61

to=${1:?name the folder to install into}
version=$(sed -n 's/.*toolchain: *"\([0-9.]*\)".*/\1/p' "$(dirname "$0")/../workspace.blood")
case "$(uname -sm)" in
    'Linux x86_64') host=linux-x86_64 ;;
    'Linux aarch64') host=linux-arm64 ;;
    *) echo "there is no Blood for $(uname -sm) here, see https://github.com/anomalyco/blood" >&2; exit 1 ;;
esac

file="blood-$version-$host.tar.gz"
from="https://github.com/anomalyco/blood/releases/download/v$version"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
curl -fsSL --proto '=https' --retry 3 --output-dir "$work" -O "$from/SHA256SUMS.txt" -O "$from/$file"
(
    cd "$work"
    echo "$LIST_SHA256  SHA256SUMS.txt" | sha256sum -c -
    grep -F "  $file" SHA256SUMS.txt | sha256sum -c -
)
mkdir -p "$to"
tar -xzf "$work/$file" -C "$to" --no-same-owner
# Blood refuses to run from files that others could change.
chmod -R go-w "$to"
"$to/blood" --version
