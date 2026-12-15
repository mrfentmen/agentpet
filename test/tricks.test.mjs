#!/usr/bin/env node
/**
 * Headless tests for the trick registry and the pure label helpers.
 *
 * The registry is the contract shared by the renderer, CLI, director, plugin
 * and tests: names, labels, durations and kinds must all stay consistent.
 */

import assert from "node:assert/strict"
import { DUR, SHOW, TRICKS, TRICK_NAMES, renderSkater, stateAt, trickLabel } from "../src/skater.mjs"
import { fitLabel, labelCell } from "../src/label.mjs"

let checks = 0
const ok = (name) => { checks++; console.log(`PASS ${name}`) }

// ---- registry -------------------------------------------------------------
assert.equal(TRICK_NAMES.length, 22)
for (const name of TRICK_NAMES) {
  const t = TRICKS[name]
  assert.ok(t, `${name} missing`)
  assert.ok(t.label.length > 0 && t.label.length <= 12, `${name} label too long: ${t.label}`)
  assert.ok(Number.isFinite(t.dur) && t.dur > 0 && t.dur <= 3, `${name} bad duration ${t.dur}`)
  assert.equal(DUR[name], t.dur)
  assert.ok(["ride", "air", "flip", "grind", "manual", "land", "bail", "recover"].includes(t.kind), `${name} bad kind`)
}
const labels = TRICK_NAMES.map((n) => TRICKS[n].label)
assert.equal(new Set(labels).size, labels.length, "labels must be unique")
ok("22 tricks with unique labels, sane durations and kinds")

for (const required of ["manual", "grind", "boardslide", "heelflip", "treflip", "impossible", "shuv360", "boneless", "nocomply", "land", "hardflip", "laserflip", "nosegrind", "tailslide"]) {
  assert.ok(TRICK_NAMES.includes(required), `missing new trick ${required}`)
}
ok("all newly added tricks are registered")

assert.equal(trickLabel("treflip"), "360 flip")
assert.equal(trickLabel("grind"), "50-50")
assert.equal(trickLabel("does-not-exist"), "does-not-exist")
ok("trickLabel uses display labels and falls back to the name")

// ---- show reel ------------------------------------------------------------
for (const state of SHOW) assert.ok(DUR[state], `SHOW contains unknown ${state}`)
const seen = new Set()
const total = SHOW.reduce((n, s) => n + DUR[s], 0)
for (let t = 0; t < total; t += 0.013) {
  const { state, lt } = stateAt(t)
  assert.ok(DUR[state], `stateAt returned unknown ${state}`)
  assert.ok(lt >= 0 && lt < DUR[state], `bad local time ${lt} for ${state}`)
  seen.add(state)
}
for (const state of SHOW) assert.ok(seen.has(state), `show reel never reached ${state}`)
ok(`stateAt covers the ${SHOW.length}-trick reel with valid local times`)

// ---- renderer smoke for every trick --------------------------------------
const hashes = new Set()
for (const name of TRICK_NAMES) {
  const buf = renderSkater(96, 96, name, DUR[name] * 0.5)
  assert.equal(buf.length, 96 * 96 * 4)
  let h = 2166136261 >>> 0
  for (let i = 0; i < buf.length; i++) { h ^= buf[i]; h = Math.imul(h, 16777619) >>> 0 }
  hashes.add(h)
}
assert.equal(hashes.size, TRICK_NAMES.length, "every trick must render a distinct frame")
ok("every trick renders a distinct 96x96 frame")

// ---- label placement ------------------------------------------------------
const br = labelCell({ at: { row: 22, col: 83 }, imageRows: 8, corner: "bottom-right", rows: 30, cols: 97 })
assert.deepEqual(br, { row: 21, col: 83, maxLen: 15 })
ok("bottom-right label sits one row above the pet, clipped to the pane")

const tr = labelCell({ at: { row: 1, col: 90 }, imageRows: 8, corner: "top-right", rows: 30, cols: 97 })
assert.deepEqual(tr, { row: 9, col: 90, maxLen: 8 })
ok("top-right label sits below the pet and clips to 8 cells")

const tl = labelCell({ at: { row: 1, col: 1 }, imageRows: 8, corner: "top-left", rows: 30, cols: 97 })
assert.deepEqual(tl, { row: 9, col: 1, maxLen: 24 })
ok("top-left label lands below the pet at column 1")

const bl = labelCell({ at: { row: 23, col: 1 }, imageRows: 7, corner: "bottom-left", rows: 30, cols: 97 })
assert.equal(bl.row, 22)
assert.equal(bl.col, 1)
ok("bottom-left label sits above the pet")

assert.deepEqual(
  labelCell({ at: { row: 1, col: 95 }, imageRows: 4, corner: "bottom-left", rows: 30, cols: 97 }),
  { row: 1, col: 95, maxLen: 3 },
)
ok("label clamps at the top row and the right edge")

// ---- label clipping -------------------------------------------------------
assert.equal(fitLabel("boardslide", 24), "boardslide")
assert.equal(fitLabel("boardslide", 4), "boar")
assert.equal(fitLabel("boardslide", 0), "")
assert.equal(fitLabel("any", -3), "")
assert.equal(fitLabel("360 flip", 8), "360 flip")
ok("fitLabel clips to the available cells and never returns more than asked")

console.log(`\nTRICKS PASS — ${checks} checks`)
