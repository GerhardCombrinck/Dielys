#!/bin/sh
# Runs `swift` for the iPhone app's logic package (ios/DielysCore, ADR 0022).
#
#   scripts/swift.sh test
#   scripts/swift.sh build
#
# Uses the `swift` on PATH when there is one. Otherwise runs the official Swift
# image in Docker, with the repository mounted and the build output kept in a
# named volume (`dielys-swift-build`) so it is neither rebuilt every time nor
# written into the working tree. Exits 3 when neither is available.
#
# The image is pinned here and in .github/workflows/ci.yml; change both together.

set -eu

SWIFT_IMAGE="${DIELYS_SWIFT_IMAGE:-swift:6.4-noble}"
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

MSYS_NO_PATHCONV=1 exec docker run --rm \
  -v "$HOST_ROOT:/repo" \
  -v dielys-swift-build:/build \
  -w /repo/ios/DielysCore \
  "$SWIFT_IMAGE" \
  swift "$@" --scratch-path /build
