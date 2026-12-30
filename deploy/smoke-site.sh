#!/usr/bin/env bash
# Runs the image of the website with the limits of its compose file, asks it everything that
# tests/site asks, and then starts the compose file itself and asks from a neighbour's place.
#   deploy/smoke-site.sh IMAGE
set -euo pipefail
cd "$(dirname "$0")/.."
image=${1:?name an image}
id=bh-site-$$
export BLOODHOG_SITE_IMAGE=$image

compose() { docker compose --env-file /dev/null -p "$id" -f deploy/docker-compose.site.yml "$@"; }
fail() {
    echo "FAIL: $*" >&2
    docker logs "$id" >&2 || true
    compose logs >&2 || true
    exit 1
}
made=
cleanup() {
    docker rm -f "$id" >/dev/null 2>&1 || true
    compose down >/dev/null 2>&1 || true
    [ -z "$made" ] || docker network rm coolify >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker run -d --name "$id" --read-only --memory 768m --cap-drop ALL --security-opt no-new-privileges -p 127.0.0.1::8080 "$image" >/dev/null
for _ in $(seq 60); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$id")" = healthy ] && break
    sleep 0.5
done
[ "$(docker inspect -f '{{.State.Health.Status}}' "$id")" = healthy ] || fail "did not get healthy"
SITE_URL="http://$(docker port "$id" 8080/tcp | head -1)" node --test tests/site/*.test.mjs || fail "the website is not as it should be"
[ "$(docker exec "$id" id -u)" = 10001 ] || fail "it does not run as its own user"
docker exec "$id" sh -c '[ ! -e /opt/bloodhog-site/site/make ] && [ -z "$(find /opt/bloodhog-site -name ".*")" ]' || fail "the image has files the website does not need"
docker stop -t 15 "$id" >/dev/null
code=$(docker inspect -f '{{.State.ExitCode}}' "$id")
[ "$code" = 0 ] || fail "SIGTERM ended with $code"
echo "ok: the image serves the website, as a user without rights, and stops when told"

docker network inspect coolify >/dev/null 2>&1 || { docker network create coolify >/dev/null; made=yes; }
compose up -d --no-build --wait >/dev/null 2>&1 || fail "the compose file did not get healthy"
# shellcheck disable=SC2016 # The inner shell expands it.
said=$(docker run --rm --network coolify --entrypoint bash "$image" -c \
    'exec 3<>/dev/tcp/bloodhog-site/8080 && printf "GET / HTTP/1.0\r\nHost: x\r\n\r\n" >&3 && head -n 1 <&3')
[[ $said == *' 200 '* ]] || fail "a neighbour cannot reach http://bloodhog-site:8080: $said"
echo "ok: the compose file works, and the proxy's network finds it"
