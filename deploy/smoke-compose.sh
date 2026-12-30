#!/usr/bin/env bash
# Starts both compose files in a network that exists already, as beside a proxy of one's own, and asks
# the server from another container by its alias. Then it replaces the container, as an update does.
#   deploy/smoke-compose.sh IMAGE
set -euo pipefail
cd "$(dirname "$0")"
image=${1:?name an image}
id=bh-compose-$$
export BLOODHOG_IMAGE=$image BLOODHOG_URL=https://stats.example.com
export BLOODHOG_NETWORK=$id BLOODHOG_NETWORK_EXTERNAL=true BLOODHOG_ALIAS=analytics BLOODHOG_LISTEN=127.0.0.1:0

compose() { docker compose --env-file /dev/null -p "$id" -f "$file" "$@"; }
fail() { echo "FAIL: $file: $*" >&2; compose logs >&2 || true; exit 1; }
cleanup() {
    for file in docker-compose.yml docker-compose.coolify.yml; do compose down -v >/dev/null 2>&1 || true; done
    docker network rm "$id" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker network create "$id" >/dev/null

# The first line of what the server says to a neighbour.
ask() {
    # shellcheck disable=SC2016 # The inner shell expands it.
    docker run --rm --network "$id" --entrypoint bash "$image" -c \
        'exec 3<>"/dev/tcp/$0/8080" && printf "GET /readyz HTTP/1.0\r\nHost: x\r\n\r\n" >&3 && head -n 1 <&3' "$1" 2>/dev/null
}

for file in docker-compose.yml docker-compose.coolify.yml; do
    compose up -d --no-build --wait >/dev/null 2>&1 || fail "did not get healthy"
    [[ $(ask analytics) == *' 200 '* ]] || fail "a neighbour cannot reach http://analytics:8080"
    first=$(compose ps -q)
    BLOODHOG_ALIAS=renamed compose up -d --no-build --wait >/dev/null 2>&1 || fail "did not get healthy after an update"
    [ "$(compose ps -q)" != "$first" ] || fail "the container is still the old one"
    [[ $(ask renamed) == *' 200 '* ]] || fail "the new container does not answer"
    if ask analytics; then fail "the old alias still answers"; fi
    compose down -v >/dev/null 2>&1
    echo "ok: $file joins a network that exists, under an alias, and replaces its container"
done

file=docker-compose.yml
unset BLOODHOG_NETWORK BLOODHOG_NETWORK_EXTERNAL BLOODHOG_ALIAS
compose up -d --no-build --wait >/dev/null 2>&1 || fail "did not get healthy with a network of its own"
curl -fsS -m 5 "http://$(compose port bloodhog 8080)/readyz" >/dev/null || fail "the host cannot reach it"
echo "ok: $file works without any setting"
