#!/bin/sh
# Builds everything a release holds into one folder. The Dockerfile copies that folder as it is.
#   scripts/build.sh DIR
set -eu
mkdir -p "${1:?name the folder to build into}"
out=$(cd "$1" && pwd)
cd "$(dirname "$0")/.."
# Needs the network. What comes in is checked against package.lock, and nothing is fetched after it.
blood pkg fetch
blood build app/cli --release --offline -o "$out/bloodhog"

# The module of the web pages, where this tree has them, beside the program. It is compressed here,
# because the server runs on a read-only disk. BLOOD_CPU is meant for servers: `generic` made this
# module a quarter larger.
if [ -d app/wasm ]; then
    mkdir -p "$out/assets"
    env -u BLOOD_CPU blood build app/wasm --offline -o "$out/assets/ui.wasm" --emit cdylib --target wasm32-unknown-unknown --opt z --lto full
    find "$out/assets" -type f ! -name '*.gz' ! -name '*.br' -exec gzip -9kf {} \; -exec brotli -q 11 -kf {} \;
fi
