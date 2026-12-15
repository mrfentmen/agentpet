#!/bin/sh
# Launch exactly ONE agentpet kitty window and start the pet inside it.
#
# Uses `open -na kitty` so LaunchServices owns the process and the window
# survives agent tool cleanup. A unix remote-control socket gives us ground
# truth (ls / get-text / screenshot) without Screen Recording permission.
#
# Safe by construction: only ever touches the kitty process whose argv carries
# OUR socket path, never any other kitty instance.
set -eu

SOCK=/tmp/agentpet-pet.sock
PIDFILE=/tmp/agentpet-pet.pid
REPO=/Users/test/agentpet
NODE=/Users/test/.local/node/bin/node

say() { printf '%s\n' "$*"; }
quote() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

# Optional real mesh: AGENTPET_MODEL=/abs/file.glb (plus AGENTPET_RIG,
# AGENTPET_RIG_FROM, AGENTPET_CLIP, AGENTPET_YAW). No model means the
# procedural box skater.
MODEL_ARGS=""
[ -n "${AGENTPET_MODEL:-}" ] && MODEL_ARGS="$MODEL_ARGS --model $(quote "$AGENTPET_MODEL")"
[ -n "${AGENTPET_RIG:-}" ] && MODEL_ARGS="$MODEL_ARGS --rig $(quote "$AGENTPET_RIG")"
[ -n "${AGENTPET_RIG_FROM:-}" ] && MODEL_ARGS="$MODEL_ARGS --rig-from $(quote "$AGENTPET_RIG_FROM")"
[ -n "${AGENTPET_CLIP:-}" ] && MODEL_ARGS="$MODEL_ARGS --clip $(quote "$AGENTPET_CLIP")"
[ -n "${AGENTPET_YAW:-}" ] && MODEL_ARGS="$MODEL_ARGS --model-yaw $AGENTPET_YAW"
[ "${AGENTPET_NO_CLIPS:-0}" = "1" ] && MODEL_ARGS="$MODEL_ARGS --no-clips"
[ "${AGENTPET_AUTORIG:-0}" = "1" ] && MODEL_ARGS="$MODEL_ARGS --autorig"
[ "${AGENTPET_ROAM:-0}" = "1" ] && MODEL_ARGS="$MODEL_ARGS --roam"

# Already running? Do not spawn a second window.
if [ -S "$SOCK" ] && kitten @ --to "unix:$SOCK" ls >/dev/null 2>&1; then
  existing=$(cat "$PIDFILE" 2>/dev/null || true)
  say "agentpet window already running on $SOCK (pid ${existing:-unknown}); not spawning another."
  exit 0
fi

rm -f "$SOCK" "$PIDFILE"

open -na kitty --args --session none --hold --listen-on "unix:$SOCK" \
  -o remember_window_size=no -o initial_window_width=100c -o initial_window_height=32c \
  -o remember_window_position=no -e /bin/sh

# Wait up to ~15s for the control socket.
i=0
while [ "$i" -lt 150 ]; do
  if kitten @ --to "unix:$SOCK" ls >/dev/null 2>&1; then
    break
  fi
  i=$((i + 1))
  sleep 0.1
done

if ! kitten @ --to "unix:$SOCK" ls >/dev/null 2>&1; then
  say "error: agentpet kitty socket never became ready ($SOCK)" >&2
  exit 1
fi

# Record the kitty PID for this socket only.
pid=""
for p in $(pgrep -f "agentpet-pet.sock" 2>/dev/null || true); do
  cmd=$(ps -o command= -p "$p" 2>/dev/null || true)
  case "$cmd" in
    /Applications/kitty.app/Contents/MacOS/kitty*) pid=$p ;;
  esac
done
if [ -n "$pid" ]; then
  printf '%s\n' "$pid" > "$PIDFILE"
fi

# Make the window a sane size, make sure it is shown, raise it, then start the pet.
kitten @ --to "unix:$SOCK" resize-os-window --action=resize --unit=cells --width=100 --height=32 >/dev/null 2>&1 || true
kitten @ --to "unix:$SOCK" resize-os-window --action=show >/dev/null 2>&1 || true
kitten @ --to "unix:$SOCK" focus-window --match id:1 >/dev/null 2>&1 || true
osascript -e 'tell application "kitty" to activate' >/dev/null 2>&1 || true

kitten @ --to "unix:$SOCK" send-text --match id:1 \
  "cd $REPO\n$NODE pet.mjs skate --size ${AGENTPET_SIZE:-360} --clear --label --events /tmp/pet-events.json$MODEL_ARGS\n"

say "agentpet window ready: socket=$SOCK pid=${pid:-unknown} (stop with scripts/pet-stop.sh)"
