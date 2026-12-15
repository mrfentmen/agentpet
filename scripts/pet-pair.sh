#!/bin/sh
# Two independent pets side by side in ONE kitty OS window (two panes).
#
# Why panes instead of one tty: each pet is its own process with its own image
# id range, its own geometry query and its own cursor. Two processes writing
# graphics chunks interleaved into the same tty would corrupt each other's
# transmissions; separate panes make independence real rather than hoped-for.
#
# The split happens BEFORE either pet starts, because a pet measures its pane
# once and then pins the image with C=1; a later reflow would strand it.
set -eu

SOCK=/tmp/agentpet-pet.sock
PIDFILE=/tmp/agentpet-pet.pid
REPO=/Users/test/agentpet
NODE=/Users/test/.local/node/bin/node
# Each pane owns its event stream. The right default matches the OpenCode
# plugin's AGENTPET_EVENTS default; point the left one at a second session's
# file to run two independent agents side by side.
EVENTS_LEFT=${AGENTPET_EVENTS_LEFT:-/tmp/pet-events-left.json}
EVENTS_RIGHT=${AGENTPET_EVENTS_RIGHT:-/tmp/pet-events.json}

say() { printf '%s\n' "$*"; }
quote() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }
MODEL_ARGS=""
[ -n "${AGENTPET_MODEL:-}" ] && MODEL_ARGS="$MODEL_ARGS --model $(quote "$AGENTPET_MODEL")"
[ -n "${AGENTPET_RIG:-}" ] && MODEL_ARGS="$MODEL_ARGS --rig $(quote "$AGENTPET_RIG")"
[ -n "${AGENTPET_RIG_FROM:-}" ] && MODEL_ARGS="$MODEL_ARGS --rig-from $(quote "$AGENTPET_RIG_FROM")"
[ -n "${AGENTPET_CLIP:-}" ] && MODEL_ARGS="$MODEL_ARGS --clip $(quote "$AGENTPET_CLIP")"
[ -n "${AGENTPET_YAW:-}" ] && MODEL_ARGS="$MODEL_ARGS --model-yaw $AGENTPET_YAW"
[ "${AGENTPET_NO_CLIPS:-0}" = "1" ] && MODEL_ARGS="$MODEL_ARGS --no-clips"
[ "${AGENTPET_AUTORIG:-0}" = "1" ] && MODEL_ARGS="$MODEL_ARGS --autorig"
[ "${AGENTPET_ROAM:-0}" = "1" ] && MODEL_ARGS="$MODEL_ARGS --roam"

if [ -S "$SOCK" ] && kitten @ --to "unix:$SOCK" ls >/dev/null 2>&1; then
  say "agentpet window already running on $SOCK; not spawning another."
  exit 0
fi

rm -f "$SOCK" "$PIDFILE"

open -na kitty --args --session none --hold --listen-on "unix:$SOCK" \
  -o remember_window_size=no -o initial_window_width=100c -o initial_window_height=32c \
  -o remember_window_position=no -e /bin/sh

i=0
while [ "$i" -lt 150 ]; do
  if kitten @ --to "unix:$SOCK" ls >/dev/null 2>&1; then break; fi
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
[ -n "$pid" ] && printf '%s\n' "$pid" > "$PIDFILE"

kitten @ --to "unix:$SOCK" resize-os-window --action=resize --unit=cells --width=100 --height=32 >/dev/null 2>&1 || true
kitten @ --to "unix:$SOCK" resize-os-window --action=show >/dev/null 2>&1 || true
kitten @ --to "unix:$SOCK" focus-window --match id:1 >/dev/null 2>&1 || true
osascript -e 'tell application "kitty" to activate' >/dev/null 2>&1 || true

# Split first (grid layout puts two windows side by side), then start pets.
right=$(kitten @ --to "unix:$SOCK" launch --match id:1 --type=window)
sleep 0.6

# Left: its own (usually quiet) stream. Right: the OpenCode plugin's events.
kitten @ --to "unix:$SOCK" send-text --match id:1 \
  "cd $REPO\n$NODE pet.mjs skate --size ${AGENTPET_SIZE:-320} --clear --label --corner bottom-left --id-base 1 --events $EVENTS_LEFT$MODEL_ARGS\n"
kitten @ --to "unix:$SOCK" send-text --match "id:$right" \
  "cd $REPO\n$NODE pet.mjs skate --size ${AGENTPET_SIZE:-320} --clear --label --corner bottom-right --id-base 5000 --events $EVENTS_RIGHT$MODEL_ARGS\n"

say "agentpet pair ready: socket=$SOCK panes=1,$right pid=${pid:-unknown}"
say "  left  events: $EVENTS_LEFT"
say "  right events: $EVENTS_RIGHT"
say "  stop with scripts/pet-stop.sh"
