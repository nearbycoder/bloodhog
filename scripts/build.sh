#!/bin/sh
# Builds everything a release holds into one folder. The Dockerfile copies that folder as it is.
#   scripts/build.sh DIR
set -eu
mkdir -p "${1:?name the folder to build into}"
out=$(cd "$1" && pwd)
cd "$(dirname "$0")/.."
# Needs the network. What comes in is checked against package.lock, and nothing is fetched after it. The
# style sheet, the scripts and the WASM module of the pages are in the source as app/assets/files.blood
# and pkg/wire/tracker_js.blood, so the program is the whole release.
blood pkg fetch
blood build app/cli --release --offline -o "$out/bloodhog"
