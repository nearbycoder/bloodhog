#!/usr/bin/env bash
# Moves the branch `production` to a new commit whose compose files name one image by digest. Servers
# that watch the branch then deploy that image.
#   deploy/release.sh REGISTRY/NAME@sha256:DIGEST
#   deploy/release.sh REGISTRY/NAME@sha256:DIGEST site     the website, on the branch `production-site`
#
# Run it in a full clone, at the commit the image was built from. CI does, after everything passed.
#
# The branch holds only what an operator needs, and no source: a push that brings workflow files
# needs a permission that GITHUB_TOKEN cannot have. Each release is one commit on top of the last, so
# nothing is forced, and going back means moving the branch to an earlier commit.
set -euo pipefail
cd "$(dirname "$0")/.."

image=${1:-}
[[ $image =~ ^[a-z0-9.-]+(:[0-9]+)?(/[a-z0-9._-]+)+@sha256:[0-9a-f]{64}$ ]] || {
    echo "'$image' is not an image with a digest, such as ghcr.io/someone/bloodhog@sha256:..." >&2
    exit 2
}
case "${2-}" in
'') branch=production files=(docker-compose.yml docker-compose.coolify.yml) help=docs/self-hosting.md ;;
site) branch=production-site files=(docker-compose.site.yml) help=docs/DESIGN.md ;;
*) echo "'$2' is not something to release: say site, or nothing" >&2; exit 2 ;;
esac
source=$(git rev-parse HEAD)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

old=
if git ls-remote --exit-code --heads origin "refs/heads/$branch" >/dev/null; then
    git fetch --quiet --no-tags origin "$branch"
    old=$(git rev-parse FETCH_HEAD)
    was=$(git log -1 --format='%(trailers:key=Source,valueonly)' "$old" | head -1)
    # An old run that somebody started again must not undo a newer release.
    if [ -n "$was" ] && [ "$was" != "$source" ] && git merge-base --is-ancestor "$source" "$was" 2>/dev/null; then
        echo "$branch is at $was, which is newer than $source. To go back, move the branch, see $help" >&2
        exit 1
    fi
fi

mkdir "$work/tree"
for file in "${files[@]}"; do
    sed -e '/# source only$/d' -e "s|^\( *image: \).*# the release puts its image here\$|\1$image|" "deploy/$file" >"$work/tree/$file"
    if [ "$(grep -cxF "    image: $image" "$work/tree/$file")" != 1 ] || grep -qE '^ *build:|BLOODHOG_(SITE_)?IMAGE' "$work/tree/$file"; then
        echo "deploy/$file does not have the marks this script looks for" >&2
        exit 1
    fi
done
cp LICENSE "$work/tree/"
if [ "$branch" = production ]; then
    cp deploy/.env.example "$work/tree/"
    # The compose files move to the root. Other guides and the full README stay with the source.
    # Link the exact version built here, including releases from a fork.
    mkdir "$work/tree/docs"
    repository=${GITHUB_REPOSITORY:-nearbycoder/bloodhog}
    [[ $repository =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || { echo "invalid GitHub repository" >&2; exit 2; }
    base="https://github.com/$repository/blob/$source"
    sed -E -e 's|\(\.\./deploy/|(../|g' \
        -e "s@]\(\.\./README\.md@]($base/README.md@g" \
        -e "s@]\(([A-Za-z0-9_-]+\.md)([#)])@]($base/docs/\1\2@g" \
        docs/self-hosting.md >"$work/tree/docs/self-hosting.md"
    cat >"$work/tree/README.md" <<EOF
# bloodhog, ready to run

This branch is made by a machine. Its compose files name the newest image that passed every check:

    $image

It was built from commit $source. [docs/self-hosting.md](docs/self-hosting.md) says how to run it. The source is on the main branch.
EOF
else
    cat >"$work/tree/README.md" <<EOF
# The website of bloodhog, ready to run

This branch is made by a machine. Its compose file names the newest image of the website that passed every check:

    $image

It was built from commit $source. The source is in the folders site and app/site of the main branch, and docs/DESIGN.md there says how a release works.
EOF
fi

export GIT_DIR GIT_INDEX_FILE="$work/index"
GIT_DIR=$(git rev-parse --absolute-git-dir)
git --work-tree="$work/tree" add --all --force "$work/tree"
tree=$(git write-tree)
if [ -n "$old" ] && [ "$tree" = "$(git rev-parse "$old^{tree}")" ]; then
    echo "$branch already has this release"
    exit 0
fi
export GIT_AUTHOR_NAME='github-actions[bot]' GIT_AUTHOR_EMAIL='41898282+github-actions[bot]@users.noreply.github.com'
export GIT_COMMITTER_NAME=$GIT_AUTHOR_NAME GIT_COMMITTER_EMAIL=$GIT_AUTHOR_EMAIL
new=$(printf 'Release %s\n\nImage: %s\nSource: %s\n' "${source:0:12}" "$image" "$source" | git commit-tree "$tree" ${old:+-p "$old"})
git push origin "$new:refs/heads/$branch"
echo "$branch is at $new"
