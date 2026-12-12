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

if [ -z "$PORT" ]; then
  PORT=$((8800 + $(printf '%s' "$SLUG" | cksum | cut -d' ' -f1) % 100))
fi
TMP="${TMPDIR:-/tmp}"
DIR="${TMP%/}/wd-dev-$SLUG"
STATE="$DIR/state"
USER_DATA="$DIR/vscode-user"
EXTENSIONS="$DIR/vscode-extensions"

stop_all() {
  pkill -f -- "--user-data-dir=$USER_DATA" 2>/dev/null || true
  local lock="$STATE/vscode-host.json"
  if [ -f "$lock" ]; then
    local pid group
    pid=$(node -e 'const l=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(String(l.pid))' "$lock")
    group=$(node -e 'const l=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(String(l.group))' "$lock")
    if [ "$group" = "true" ]; then
      kill -TERM "-$pid" 2>/dev/null || true
    else
      kill -TERM "$pid" 2>/dev/null || true
    fi
  fi
  echo "isolated instance $SLUG stopped"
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
  "security.workspace.trust.enabled": false
}
EOF

env -u ELECTRON_RUN_AS_NODE code --new-window --user-data-dir="$USER_DATA" --extensions-dir="$EXTENSIONS" \
  --extensionDevelopmentPath="$REPO/apps/vscode" ${WD_DEV_CODE_ARGS:-} "$REPO"

echo "isolated instance $SLUG: gateway on http://127.0.0.1:$PORT, state $STATE (stop: pnpm dev:isolated stop --name $SLUG)"
