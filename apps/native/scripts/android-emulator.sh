#!/usr/bin/env bash
# Boot the one Android emulator, headless, run the app on it with hot reload, and stop it on exit.
#   apps/native/scripts/android-emulator.sh [member]   member names the build lock holder (default: $USER)
#   WD_WINDOW=1 shows its window. The AVD `light` is plain AOSP without Google services; never create another one.
set -eu
here="$(cd "$(dirname "$0")/.." && pwd)"
sdk="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
adb="$sdk/platform-tools/adb"
export ANDROID_HOME="$sdk"
export ANDROID_NDK_HOME="${ANDROID_NDK_HOME:-$HOME/Library/Android/android-ndk-r30}"
export JAVA_HOME="${JAVA_HOME:-/Applications/Android Studio.app/Contents/jbr/Contents/Home}"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-6}" CARGO_INCREMENTAL="${CARGO_INCREMENTAL:-1}"
avd=light
port=5580
serial="emulator-$port"
image='system-images;android-36;default;arm64-v8a'
started='' warm='' app=''

# Only what this run started: the emulator is stopped by its own process id, never by serial.
cleanup() {
  for pid in $warm $app $started; do kill "$pid" 2>/dev/null || true; done
  if [ -n "$started" ]; then wait "$started" 2>/dev/null || true; fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# One run at a time: a kernel flock on fd 9 that this shell holds until it exits. Children close it, so none outlives it.
mkdir -p /tmp/workerdeck-locks
exec 9>>/tmp/workerdeck-locks/emulator
busy() {
  echo "an Android emulator is already running; only one at a time, wait for its owner to stop it" >&2
  exit 1
}
perl -e 'use Fcntl qw(:flock); open(my $f, ">&=", 9) or exit 1; exit(flock($f, LOCK_EX|LOCK_NB) ? 0 : 1)' || busy
devices="$("$adb" devices 9>&-)"
case "$devices" in *emulator-*) busy ;; esac

avds="$("$sdk/emulator/emulator" -list-avds 9>&-)"
if ! grep -qx "$avd" <<<"$avds"; then
  tools="$sdk/cmdline-tools/latest/bin"
  yes | "$tools/sdkmanager" "$image" >/dev/null
  echo no | "$tools/avdmanager" create avd -n "$avd" -k "$image" >/dev/null
  ini="${ANDROID_AVD_HOME:-$HOME/.android/avd}/$avd.avd/config.ini"
  sed -i '' -E '/^(hw\.ramSize|hw\.lcd\.(width|height|density)|disk\.dataPartition\.size) *=/d' "$ini"
  cat >>"$ini" <<'INI'
hw.ramSize=1024M
hw.lcd.width=720
hw.lcd.height=1600
hw.lcd.density=280
disk.dataPartition.size=4G
INI
fi

window=-no-window
if [ -n "${WD_WINDOW:-}" ]; then window=''; fi
nice -n 10 "$sdk/emulator/emulator" -avd "$avd" -port "$port" $window -cores 2 -memory 1024 -lowram -gpu host -feature -Vulkan \
  -no-audio -no-boot-anim -no-snapshot >/tmp/wd-emulator.log 2>&1 9>&- &
started=$!
tries=0
until [ "$("$adb" -s "$serial" shell getprop sys.boot_completed 2>/dev/null 9>&- | tr -d '\r')" = 1 ]; do
  tries=$((tries + 1))
  if ! kill -0 "$started" 2>/dev/null || [ "$tries" -gt 120 ]; then
    echo "the emulator did not start:" >&2
    tail -5 /tmp/wd-emulator.log >&2
    exit 1
  fi
  sleep 1
done
if ! kill -0 "$started" 2>/dev/null; then
  echo "the emulator stopped during startup, see /tmp/wd-emulator.log" >&2
  exit 1
fi
cd "$here"

# nsh run builds inside its own long-lived process, so the lock covers a warm-up run that ends once the app connects;
# the dev session below then starts on a fresh build cache and compiles nothing.
log="$(mktemp -t wd-android-warmup)"
../../scripts/locked "${1:-$USER}" nsh run --target android --device "$serial" >"$log" 2>&1 9>&- &
warm=$!
echo "building under the lock (log: $log)"
until grep -q ' connected, build' "$log"; do
  if ! kill -0 "$warm" 2>/dev/null; then
    cat "$log"
    exit 1
  fi
  sleep 2
done
kill "$warm"
wait "$warm" 2>/dev/null || true
warm=
rm -f "$log"
nsh run --target android --device "$serial" 9>&- &
app=$!
wait "$app"
