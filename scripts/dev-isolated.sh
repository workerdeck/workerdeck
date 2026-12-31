#!/usr/bin/env bash
# pnpm dev:isolated [--port N] [--name SLUG] [--build: also rebuild the dashboard] | pnpm dev:isolated stop [--name SLUG]
# WD_DEV_CODE_ARGS passes extra arguments to VS Code (e.g. --remote-debugging-port=9351 to drive the window over CDP).
#
# A throwaway VS Code running the extension from THIS checkout, whose Host Mode launches a gateway from this
# checkout on its own port and state dir. The everyday gateway and VS Code are never touched.
set -euo pipefail

REPO=$(cd "$(dirname "$0")/.." && pwd)
SLUG=$(basename "$REPO")
PORT=""
BUILD=0
STOP=0

while [ $# -gt 0 ]; do
  case "$1" in
    stop) STOP=1 ;;
    --port) PORT="$2"; shift ;;
    --name) SLUG="$2"; shift ;;
    --build) BUILD=1 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

case "$SLUG" in
  ""|*/*|*$'\n'*) echo "invalid isolated instance name" >&2; exit 2 ;;
esac

if [ -z "$PORT" ]; then
  PORT=$((8800 + $(printf '%s' "$SLUG" | cksum | cut -d' ' -f1) % 100))
fi
TMP="${TMPDIR:-/tmp}"
DIR="${TMP%/}/wd-dev-$SLUG"
STATE="$DIR/state"
# VS Code quits without a word when its socket path passes the system's limit (103 bytes on macOS).
if [ "$STOP" = 0 ] && [ $(($(printf '%s' "$DIR" | wc -c) + 30)) -gt 103 ]; then
  echo "the name $SLUG is too long for a VS Code socket path: pass a shorter --name" >&2
  exit 2
fi
USER_DATA="$DIR/vscode-user"
EXTENSIONS="$DIR/vscode-extensions"

instance_pids() {
  ps -axww -o uid=,pid=,ucomm=,args= | WD_DIR="$DIR" awk -v uid="$(id -u)" -v main="$1" '
    BEGIN { dir = ENVIRON["WD_DIR"] }
    $1 == uid {
      cmd = $0 " "
      if ($3 ~ /^(Code|code|code-insiders|Electron)$/ && index(cmd, " --user-data-dir=" dir "/vscode-user ")) {
        if (!main || index(cmd, " --extensions-dir=" dir "/vscode-extensions ")) print $2
      } else if (!main && $3 ~ /^chrome_crashpad/ && index(cmd, " --database=" dir "/vscode-user/Crashpad ")) {
        print $2
      } else if (!main && $3 == "node" && index(cmd, " --state-dir " dir "/state ") && index(cmd, " --config " dir "/config.mjs ")) {
        print $2
      }
    }'
}

stop_all() {
  local pids pid attempt
  pids=$(instance_pids 1)
  for pid in $pids; do
    kill -TERM "$pid" 2>/dev/null || true
  done
  for ((attempt=0; attempt<=50; attempt++)); do
    pids=$(instance_pids 0)
    if [ -z "$pids" ]; then
      echo "isolated instance $SLUG stopped"
      return
    fi
    if [ "$attempt" = 20 ]; then
      for pid in $pids; do
        kill -TERM "$pid" 2>/dev/null || true
      done
    fi
    sleep 0.1
  done
  echo "isolated instance $SLUG still running (pids: $pids)" >&2
  return 1
}

if [ "$STOP" = 1 ]; then
  stop_all
  exit 0
fi

if [ "$BUILD" = 1 ] || [ ! -f "$REPO/packages/web/dist/index.html" ]; then
  (cd "$REPO" && pnpm --filter @workerdeck/web run build)
fi
(cd "$REPO" && pnpm --filter workerdeck-vscode run build >/dev/null)

if grep -qs '"workerdeck\.host\.' "$REPO/.vscode/settings.json"; then
  echo "warning: $REPO/.vscode/settings.json sets workerdeck.host.*; workspace settings beat the isolated ones" >&2
fi

mkdir -p "$STATE" "$USER_DATA/User" "$EXTENSIONS"
if [ -e "$HOME/.workerdeck/profiles.json" ]; then
  cp "$HOME/.workerdeck/profiles.json" "$STATE/profiles.json"
fi
echo 'export default {}' >"$DIR/config.mjs"
cat >"$USER_DATA/User/settings.json" <<EOF
{
  "workerdeck.host.enabled": true,
  "workerdeck.host.port": $PORT,
  "workerdeck.host.stateDir": "$STATE",
  "workerdeck.host.configPath": "$DIR/config.mjs",
  "workerdeck.host.binaryPath": "$REPO/scripts/workerdeck-dev",
  "workerdeck.host.keepAwake": "off",
  "workerdeck.host.shell": true,
  "security.workspace.trust.enabled": false,
  "chat.disableAIFeatures": true,
  "workbench.welcomePage.experimentalOnboarding": false,
  "workbench.startupEditor": "none"
}
EOF

env -u ELECTRON_RUN_AS_NODE code ${WD_DEV_CODE_ARGS:-} --new-window --user-data-dir="$USER_DATA" --extensions-dir="$EXTENSIONS" \
  --extensionDevelopmentPath="$REPO/apps/vscode" "$REPO"

echo "isolated instance $SLUG: gateway on http://127.0.0.1:$PORT, state $STATE (stop: pnpm dev:isolated stop --name $SLUG)"
