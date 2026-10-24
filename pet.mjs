#!/usr/bin/env node
/**
 * pet — the agent pet CLI.
 *
 * Phase 0 spike:
 *   pet demo            — spinning torus at 30fps as true-color pixels in kitty
 *   pet demo --selftest --out FILE.json
 *                       — sends N frames with acknowledgment responses required
 *                         (q=2), verifies kitty accepted every frame, writes
 *                         results JSON. Used by automated verification runs
 *                         inside a spawned kitty window.
 */

import { performance } from "node:perf_hooks"
import { renderDonut } from "./src/donut.mjs"
import { encodePNG } from "./src/png.mjs"
import { clearImage, sendFrame, hideCursor, showCursor } from "./src/kitty.mjs"
import { writeFileSync, readFileSync } from "node:fs"
import { stateAt, DUR, renderSkater } from "./src/skater.mjs"

const argv = process.argv.slice(2)
const cmd = argv[0] || "demo"
const VALUED_FLAGS = new Set(["out", "fps", "size", "frames", "id"])
const flags = {}
for (let i = cmd === "demo" ? 1 : 0; i < argv.length; i++) {
  const m = argv[i].match(/^--([^=]+)(?:=(.*))?$/)
  if (!m) continue
  const name = m[1]
  if (m[2] !== undefined) flags[name] = m[2]
  else if (VALUED_FLAGS.has(name) && i + 1 < argv.length) flags[name] = argv[++i]
  else flags[name] = true
}

const FPS = Number(flags.fps) || 30
const SIZE = Number(flags.size) || 128
const ID = 1

let A = 1.05
let B = 0.55

function frameColor() {
  const rgba = renderDonut(SIZE, SIZE, A, B)
  A += 0.021
  B += 0.043
  return encodePNG(SIZE, SIZE, rgba)
}

async function cleanup() {
  await clearImage(ID)
  await showCursor()
  process.stdout.write("\n")
}

async function runSelftest(outPath, frames = 6) {
  const boot = { boot: true, node: process.execPath, pid: process.pid, ts: new Date().toISOString() }
  if (outPath) {
    try { writeFileSync(outPath, JSON.stringify(boot, null, 2)) } catch {}
  }
  if (!process.stdout.isTTY) {
    const err = { ...boot, stage: "not-tty", pass: false }
    if (outPath) { try { writeFileSync(outPath, JSON.stringify(err, null, 2)) } catch {} }
    console.error("selftest must run inside a real terminal (kitty)")
    process.exit(1)
  }

  process.stdin.setRawMode(true)
  process.stdin.resume()
  process.stdin.setEncoding("utf8")

  const responses = []
  let acc = ""
  const resRe = /\x1b_Gi=\d+;(OK|\s*ERR[^\x1b\\\s]{0,120}[^\\]*)\x1b\\/g
  process.stdin.on("data", (d) => {
    acc += d
    let m
    while ((m = resRe.exec(acc))) {
      responses.push(m[1] === "OK" ? "OK" : String(m[1]).trimStart())
    }
    acc = acc.slice(resRe.lastIndex < acc.length ? resRe.lastIndex : acc.length)
  })

  const result = { frames, ok: 0, err: 0, errors: [], pass: false }
  await hideCursor()
  try {
    for (let f = 0; f < frames; f++) {
      await sendFrame(frameColor(), { id: ID, q: 2 })
      // responses arrive asynchronously; sleep a beat per frame
      await new Promise((r) => setTimeout(r, Math.max(30, 120)))
    }
    // wait for stragglers
    await new Promise((r) => setTimeout(r, 300))
  } finally {
    result.ok = responses.filter((r) => r === "OK").length
    result.errors = responses.filter((r) => r !== "OK")
    result.err = result.errors.length
    result.pass = result.ok >= frames
    await cleanup()
    if (outPath) writeFileSync(outPath, JSON.stringify(result, null, 2))
    // console.log for the human inside the kitty window
    console.log(`SELFTEST ${result.pass ? "PASSED" : "FAILED"} — frames=${frames} ok=${result.ok} err=${result.err}`, result.errors.slice(0, 3))
    process.exit(result.pass ? 0 : 1)
  }
}
async function runDemo(frameFn) {
  if (!process.stdout.isTTY) {
    console.error("pet demo|skate must run inside a terminal (kitty). Try: node pet.mjs demo")
    process.exit(1)
  }

  let alive = true
  process.on("SIGINT", onExit)
  process.on("SIGTERM", onExit)

  async function onExit() {
    alive = false
    await cleanup()
    process.exit(0)
  }

  await hideCursor()

  const delay = 1000 / FPS
  let t0 = performance.now()
  let i = 0
  while (alive) {
    await sendFrame(frameFn())
    i++
    t0 += delay
    const wait = t0 - performance.now()
    if (wait > 0) {
      await new Promise((r) => setTimeout(r, wait))
    } else {
      // fell behind: drop backpressure and resync
      t0 = performance.now()
    }
    if (!process.stdout.isTTY) break
  }
}

/** skate mode: cycles the show reel, or plays agent events from --events FILE
 * (JSON: {"state": "bail", "ts": <epoch ms>}). Events are written by the
 * OpenCode plugin in Phase 1; here you can drive it by hand with `pet kick`. */
function skateFrame() {
  const evPath = flags.events
  let lastTs = 0, active = null, t0 = Date.now()
  return () => {
    if (evPath) {
      try {
        const ev = JSON.parse(readFileSync(evPath, "utf8"))
        if (ev && ev.ts > lastTs && DUR[ev.state]) { lastTs = ev.ts; active = { state: ev.state, ts: ev.ts } }
      } catch {}
    }
    if (active && Date.now() - active.ts < DUR[active.state] * 1000) {
      return encodePNG(SIZE, SIZE, renderSkater(SIZE, SIZE, active.state, (Date.now() - active.ts) / 1000))
    }
    active = null
    const { state, lt } = stateAt((Date.now() - t0) / 1000)
    return encodePNG(SIZE, SIZE, renderSkater(SIZE, SIZE, state, lt))
  }
}

async function main() {
  if (cmd === "kick") {
    const st = argv[1] || "bail"
    writeFileSync(flags.out || "/tmp/pet-events.json", JSON.stringify({ state: DUR[st] ? st : "cruise", ts: Date.now() }))
    console.log("kicked:", st)
    process.exit(0)
  }
  if (cmd === "demo") {
    if (flags.selftest) await runSelftest(flags.out, Number(flags.frames) || 6)
    else await runDemo(() => frameColor())
  } else if (cmd === "skate") {
    await runDemo(skateFrame())
  } else {
    console.log(`pet ${cmd} — coming later`)
    process.exit(0)
  }
}

main().catch(async (e) => {
  console.error(e)
  await cleanup()
  process.exit(1)
})
