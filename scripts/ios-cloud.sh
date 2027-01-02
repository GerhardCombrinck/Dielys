#!/bin/bash
# Builds the iPhone app on Run Cloud's Macs and looks at it there: the quick way
# round while there is no Mac here (ios/AGENTS.md). Needs `npm install -g
# runcloud` and `runcloud login`.
#
#   scripts/ios-cloud.sh build            prints the build's id (about 80 seconds)
#   scripts/ios-cloud.sh screens ID DIR   a picture of every screen, in DIR
#
# Building is free; a simulator is $0.02 a minute. `screens` starts one and
# always closes it. Only ios/ is uploaded, committed or not.
set -euo pipefail
cd "$(dirname "$0")/.."

build() {
  local record
  record=$(runcloud xcode build ios --project Dielys.xcodeproj --scheme Dielys \
    --sdk iphonesimulator --configuration Debug --until installable \
    --idempotency-key "dielys-$(date +%s)" --json 2> >(grep "error:" | sort -u >&2))
  sed -n 's/.*"assetId": "\([^"]*\)".*/\1/p' <<<"$record"
}

picture() { rm -f "$1"; runcloud ios screenshot "$session" -o "$1" >/dev/null; }

# Kept once two in a row are the same: nothing is still sliding in.
shot() {
  local name=$1 args=() value
  shift
  for value in "$@"; do args+=("--arg=$value"); done
  runcloud ios launch-app "$session" za.co.dielys --terminate-running "${args[@]}" >/dev/null
  sleep 1
  picture "$out/$name.png"
  for _ in 1 2 3 4 5; do
    picture "$out/next.tmp.png"
    if cmp -s "$out/next.tmp.png" "$out/$name.png"; then break; fi
    cp "$out/next.tmp.png" "$out/$name.png"
  done
  rm -f "$out/next.tmp.png"
}

screens() {
  out=$2
  mkdir -p "$out"
  session=$(runcloud ios create --install-asset "$1" --inactivity-timeout 2m \
    --hard-timeout 15m --json | sed -n 's/^ *"id": "\([^"]*\)".*/\1/p' | head -1)
  trap 'runcloud ios delete "$session" >/dev/null' EXIT
  local screen
  for screen in signin lists list archived settings help; do shot "$screen" -demo "$screen"; done
  shot list-done -demo list -openDone '(groceries)'
  shot lists-archived -demo lists -archivedOpen YES
  shot signin-password -demo signin -signInMethod password
  shot lists-af -demo lists -language af
  shot settings-af -demo settings -language af
  # Not `runcloud ios appearance`: it answers ok and changes nothing.
  for screen in signin lists list settings; do shot "$screen-dark" -demo "$screen" -dark YES; done
}

case "${1:-}" in
  build) build ;;
  screens) screens "${2:?the id a build printed}" "${3:?a directory}" ;;
  *) sed -n '2,11p' "$0"; exit 2 ;;
esac
