#!/usr/bin/env node
/** Headless tests for src/status.mjs — no kitty window required. */

import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { allAnimating, collectStatus, flattenPanes, formatAge, formatStatus, framesDiffer, parsePane, readEvent } from "../src/status.mjs"

let checks = 0
const ok = (name) => { checks++; console.log(`PASS ${name}`) }

const dir = mkdtempSync(join(tmpdir(), "agentpet-status-"))
const left = join(dir, "left.json")
const right = join(dir, "right.json")
const missing = join(dir, "missing.json")
writeFileSync(left, JSON.stringify({ state: "treflip", ts: 1000 }))
writeFileSync(right, JSON.stringify({ combo: ["ollie", "kickflip"], ts: 1500 }))

const pane = (id, focused, cmdline, pid) => ({
  id,
  is_focused: focused,
  foreground_processes: cmdline ? [{ pid, cmdline }] : [],
})

const osWindows = [{
  id: 1,
  tabs: [{
    windows: [
      pane(1, false, ["/n", "pet.mjs", "skate", "--corner", "bottom-left", "--size", "200", "--id-base", "1", "--events", left], 11),
      pane(2, true, ["/n", "/repo/pet.mjs", "skate", "--size", "224", "--corner", "bottom-right", "--id-base", "5000", "--events", right], 12),
      pane(3, false, ["/bin/zsh"], 13),
    ],
  }],
}]

try {
  assert.equal(flattenPanes(osWindows).length, 3)
  assert.equal(flattenPanes(null).length, 0)
  ok("flattenPanes walks os_windows -> tabs -> windows")

  const first = parsePane(flattenPanes(osWindows)[0])
  assert.deepEqual(first, {
    paneID: 1, pid: 11, corner: "bottom-left", size: 200,
    idBase: "1", events: left, model: null, clip: null, rig: null, focused: false,
  })
  assert.equal(parsePane(flattenPanes(osWindows)[1]).size, 224)
  assert.equal(parsePane(flattenPanes(osWindows)[2]), null)
  ok("parsePane extracts flags and ignores non-pet panes")

  assert.equal(readEvent(left, 2000).state, "treflip")
  assert.equal(readEvent(left, 2000).ageMs, 1000)
  assert.equal(readEvent(right, 2000).state, "combo: ollie -> kickflip")
  assert.equal(readEvent(missing, 2000).state, "no events")
  assert.equal(readEvent(null, 2000).state, "ambient")
  ok("readEvent handles states, combos, missing files and ambient")

  assert.equal(formatAge(400), "400ms")
  assert.equal(formatAge(1500), "1.5s")
  assert.equal(formatAge(12_000), "12s")
  assert.equal(formatAge(125_000), "2m")
  ok("formatAge is compact and readable")

  const status = collectStatus({ socket: "/tmp/sock", osWindows, now: 2000 })
  assert.equal(status.windows, 1)
  assert.equal(status.panes.length, 2)
  const text = formatStatus(status)
  assert.match(text, /2 pet panes in 1 OS window \(\/tmp\/sock\)/)
  assert.match(text, /pane 1\s+pid 11\s+bottom-left\s+200px\s+id-base 1 — last treflip \(1\.0s ago\)/)
  assert.match(text, /pane 2\s+pid 12\s+bottom-right\s+224px\s+id-base 5000\s+focused — last combo: ollie -> kickflip \(500ms ago\)/)
  assert.match(text, new RegExp(`events: ${left.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`))
  ok("formatStatus renders both panes, flags and event ages")

  assert.equal(framesDiffer(Buffer.from("a"), Buffer.from("b")), true)
  assert.equal(framesDiffer(Buffer.from("a"), Buffer.from("a")), false)
  assert.equal(framesDiffer(null, Buffer.from("a")), false)
  ok("framesDiffer detects changed PNG bytes without decoding")

  const health = {
    ...status,
    panes: status.panes.map((p, i) => ({
      ...p,
      health: i === 0
        ? { animating: true, bytes: 99, error: null }
        : { animating: false, bytes: 50, error: null },
      history: i === 0 ? "#.#" : "..#",
    })),
  }
  const healthText = formatStatus(health)
  assert.match(healthText, /animation: animating/)
  assert.match(healthText, /animation: static \(two frames identical\)/)
  assert.match(healthText, /history: #\.#/)
  assert.match(healthText, /history: \.\.#/)
  const failed = formatStatus({
    ...status,
    panes: [{ ...status.panes[0], health: { animating: null, error: "boom" } }],
  })
  assert.match(failed, /animation: unavailable \(boom\)/)
  ok("formatStatus prints animation health and errors")

  assert.equal(allAnimating({ ...health, panes: health.panes.map((p) => ({ ...p, health: { animating: true } })) }), true)
  assert.equal(allAnimating(health), false, "one static pane fails the gate")
  assert.equal(allAnimating(status), false, "no health data fails the gate")
  assert.equal(allAnimating(null), false)
  ok("allAnimating is a strict gate for --strict")

  const empty = formatStatus({ socket: "/tmp/sock", windows: 0, panes: [] })
  assert.match(empty, /0 pet panes/)
  assert.match(empty, /no pet panes found/)
  ok("formatStatus reports an empty window")

  console.log(`\nSTATUS PASS — ${checks} checks`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
