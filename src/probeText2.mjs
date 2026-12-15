import { existsSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"

/**
 * v2 probe: text sanity + icat with a KNOWN-GOOD system PNG (control for the
 * encoder question) + OUR RAW pixel skater (static) + a 6s LIVE skate show.
 * Window held open (--hold) — report T2/T3/T4 in chat, then Cmd+W.
 */

const OUT = process.argv[2]
const GOOD_PNG = process.argv[3]
const out = (s) => process.stdout.write(s)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const notes = []

out("\r\n\x1b[2J\x1b[1;1H===== agentpet v2: raw pixel mode =====\r\n\r\n")
out("\x1b[32mT1: you can read this line — text + everything else before images is fine.\x1b[0m\r\n\r\n")

if (GOOD_PNG && existsSync(GOOD_PNG)) {
  out("T2: kitty's OWN icat showing a system PNG (known-good file) below:\r\n\r\n")
  const r = spawnSync("/Applications/kitty.app/Contents/MacOS/kitten", ["icat", GOOD_PNG], { encoding: "utf8" })
  notes.push({ icatGoodPng: { status: r.status, stderr: String(r.stderr || "").slice(0, 220) } })
  out("\r\n\x1b[33mT2: did THAT system image appear? (if yes = images work in kitty; our old PNG was the broken bit)\x1b[0m\r\n\r\n")
} else {
  notes.push({ icatGoodPng: "skipped" })
}

out("T3: our skater as RAW pixels (no PNG anywhere):\r\n\r\n")
const { sendRawFrame } = await import("/Users/test/agentpet/src/kitty.mjs")
const { renderSkater, stateAt } = await import("/Users/test/agentpet/src/skater.mjs")
await sendRawFrame(renderSkater(160, 160, "cruise", 0.6), 160, 160)
out("\r\n\x1b[33mT3: did the skater appear (teal hoodie, orange cap, board under feet)?\x1b[0m\r\n\r\n")

out("T4: LIVE 6-second skate show:\r\n\r\n")
const t0 = performance.now()
let frames = 0
for (;;) {
  const t = (performance.now() - t0) / 1000
  if (t > 6) break
  const { state, lt } = stateAt(t)
  await sendRawFrame(renderSkater(160, 160, state, lt), 160, 160)
  frames++
  await sleep(33)
}
notes.push({ liveFrames: frames })
out("\r\n\x1b[36mT4: did he just push, ollie, kickflip, shuvit... and BAIL?\x1b[0m\r\n")
out("\r\nReport T2 / T3 / T4 as y or n in chat. Cmd+W closes me.\r\n\r\n")

writeFileSync(OUT, JSON.stringify(notes, null, 2))
process.exit(0)
