#!/bin/sh
# Hawk + OpenCode in ONE pane, same tty.
# Roomy Hawk patrols the input-box rail (RAIL rows above bottom) at 0.6
# opacity so chat reads through him; --hold keeps him invisible until the
# first session event lands. No --clear / --label: those would wipe the chat
# or strand text. AGENTPET_HOLD=1 stops the plugin's boot-time cruise write
# so boot alone doesn't wake him.
set -eu
cd /Users/test/agentpet
NODE=/Users/test/.local/node/bin/node
export AGENTPET_HOLD=1
$NODE pet.mjs skate --size 220 --fps 30 --patrol --rail 6 --opacity 0.6 --hold --events /tmp/pet-events.json --model assets/models/tonyhawk/hawk.obj --autorig &
echo $! > /tmp/pet-bg.pid
sleep 1.5
exec /Users/test/.local/node/bin/opencode
