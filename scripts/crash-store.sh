#!/bin/sh
# Kills the store in the middle of ingest, again and again on the same file, and checks after each kill that
# every promised batch is there, whole and once. Usage: scripts/crash-store.sh [TRIALS] [WORKERS]
set -eu
trials=${1:-20}
workers=${2:-8}
cd "$(dirname "$0")/.."
dir=$(mktemp -d)
feeder=
cleanup() {
    [ -z "$feeder" ] || kill -9 "$feeder" 2>/dev/null || true
    rm -rf "$dir"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
blood build bench/store -o "$dir/store_bench" --release
db=$dir/crash.db
i=1
while [ "$i" -le "$trials" ]; do
    "$dir/store_bench" feed "$db" "$dir/acks" "$workers" &
    feeder=$!
    sleep "$(awk -v seed="$$$i" 'BEGIN { srand(seed); printf "%.3f", 0.2 + 1.8 * rand() }')"
    if ! kill -9 "$feeder"; then
        echo "trial $i: the feeder stopped by itself" >&2
        exit 1
    fi
    wait "$feeder" 2>/dev/null || true
    feeder=
    if command -v sqlite3 >/dev/null; then
        mkdir "$dir/look"
        cp "$db"* "$dir/look/"
        said=$(sqlite3 "$dir/look/crash.db" 'pragma integrity_check')
        rm -rf "$dir/look"
        [ "$said" = ok ] || { echo "trial $i: sqlite3 says: $said" >&2; exit 1; }
    fi
    printf 'trial %s: ' "$i"
    "$dir/store_bench" verify "$db" "$dir/acks" "$workers"
    i=$((i + 1))
done
echo "ok: $trials kills"
