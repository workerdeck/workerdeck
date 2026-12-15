#!/usr/bin/env bash
# Boot the WorkerDeck_API36 emulator in a window (if none is running) and run the app on it with hot reload.
#   apps/native/scripts/android-emulator.sh [member]   member names the build lock holder (default: $USER)
set -eu
here="$(cd "$(dirname "$0")/.." && pwd)"
sdk="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
adb="$sdk/platform-tools/adb"
export ANDROID_HOME="$sdk"
export ANDROID_NDK_HOME="${ANDROID_NDK_HOME:-$HOME/Library/Android/android-ndk-r30}"
export JAVA_HOME="${JAVA_HOME:-/Applications/Android Studio.app/Contents/jbr/Contents/Home}"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-6}" CARGO_INCREMENTAL="${CARGO_INCREMENTAL:-1}"
avd="${WD_AVD:-WorkerDeck_API36}"

if ! "$adb" devices | grep -q '^emulator-'; then
  nice -n 10 "$sdk/emulator/emulator" -avd "$avd" -cores 4 -gpu host -no-snapshot-save >/tmp/wd-emulator.log 2>&1 &
  "$adb" wait-for-device
  until [ "$("$adb" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; do sleep 1; done
fi
serial="$("$adb" devices | awk '/^emulator-/ {print $1; exit}')"
cd "$here"

# nsh run builds inside its own long-lived process, so the lock covers a warm-up run that ends once the app connects;
# the dev session below then starts on a fresh build cache and compiles nothing.
log="$(mktemp -t wd-android-warmup)"
../../scripts/locked "${1:-$USER}" nsh run --target android --device "$serial" >"$log" 2>&1 &
warm=$!
echo "building under the lock (log: $log)"
until grep -q 'connected' "$log"; do
  if ! kill -0 "$warm" 2>/dev/null; then
    cat "$log"
    exit 1
  fi
  sleep 2
done
kill "$warm"
wait "$warm" 2>/dev/null || true
rm -f "$log"
exec nsh run --target android --device "$serial"
