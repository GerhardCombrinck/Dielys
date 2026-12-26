#!/bin/sh
# Runs `swift` for the iPhone app's logic package (ios/DielysCore, ADR 0022).
#
#   scripts/swift.sh test
#   scripts/swift.sh build
#
# Uses the `swift` on PATH when there is one. Otherwise runs the image
# ios/Dockerfile describes (the official Swift image plus SQLite's headers) in
# Docker, building it the first time, with the repository mounted and the build
# output kept in a named volume (`dielys-swift-build`) so it is neither rebuilt
# every time nor written into the working tree. Exits 3 when neither is
# available.
#
# The Swift version is pinned in ios/Dockerfile and in .github/workflows/ci.yml;
# change both together, and raise IMAGE_REVISION here so the image is rebuilt.

set -eu

IMAGE_REVISION=1
SWIFT_IMAGE="${DIELYS_SWIFT_IMAGE:-dielys-swift:6.4-noble-$IMAGE_REVISION}"
REPO_ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)

if command -v swift >/dev/null 2>&1; then
  cd "$REPO_ROOT/ios/DielysCore"
  exec swift "$@"
fi

if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
  echo "no swift on PATH and no running Docker" >&2
  exit 3
fi

# Git Bash on Windows rewrites arguments that look like paths; the container's
# paths must reach Docker as written, and the host path in Windows form.
if command -v cygpath >/dev/null 2>&1; then
  HOST_ROOT=$(cygpath -m "$REPO_ROOT")
else
  HOST_ROOT="$REPO_ROOT"
fi

if [ -z "${DIELYS_SWIFT_IMAGE:-}" ] && ! docker image inspect "$SWIFT_IMAGE" >/dev/null 2>&1; then
  echo "building $SWIFT_IMAGE from ios/Dockerfile (once)" >&2
  MSYS_NO_PATHCONV=1 docker build -q -t "$SWIFT_IMAGE" -f "$HOST_ROOT/ios/Dockerfile" "$HOST_ROOT/ios" >&2
fi

# The DIELYS_LIVE_* variables switch on the tests that talk to a real server
# (LiveServerTests.swift). Unset, they are not passed and those tests are
# skipped. `host.docker.internal` is this machine, where a local server runs.
MSYS_NO_PATHCONV=1 exec docker run --rm \
  -v "$HOST_ROOT:/repo" \
  -v dielys-swift-build:/build \
  -w /repo/ios/DielysCore \
  --add-host=host.docker.internal:host-gateway \
  -e DIELYS_LIVE_URL -e DIELYS_LIVE_EMAIL -e DIELYS_LIVE_PASSWORD \
  "$SWIFT_IMAGE" \
  swift "$@" --scratch-path /build
