#!/bin/sh
# Stop ONLY the agentpet pet window started by scripts/pet-window.sh.
set -eu

SOCK=/tmp/agentpet-pet.sock
PIDFILE=/tmp/agentpet-pet.pid

say() { printf '%s\n' "$*"; }

if [ -f "$PIDFILE" ]; then
  pid=$(cat "$PIDFILE" 2>/dev/null || true)
  case "${pid:-}" in
    '' | *[!0-9]*)
      say "pid file does not contain a pid (${pid:-empty}); not killing anything"
      ;;
    *)
      cmd=$(ps -o command= -p "$pid" 2>/dev/null || true)
      case "$cmd" in
        '')
          say "agentpet kitty pid $pid is already gone"
          ;;
        /Applications/kitty.app/Contents/MacOS/kitty*agentpet-pet.sock*)
          kill "$pid" 2>/dev/null || true
          say "stopped agentpet kitty pid $pid"
          ;;
        *)
          say "refusing to kill pid $pid: not the agentpet kitty ($cmd)"
          ;;
      esac
      ;;
  esac
else
  say "no agentpet pid file ($PIDFILE); nothing to kill"
fi

rm -f "$SOCK" "$PIDFILE"
say "agentpet window stopped (socket and pid file removed)"
