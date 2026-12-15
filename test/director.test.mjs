#!/usr/bin/env node
/**
 * Headless tests for src/director.mjs — a fake clock makes timing exact.
 *
 * Covers event admission, stale timestamps, trick duration, combo ordering,
 * auto-land (only at the end of a combo), priority preemption and minHold.
 */

import assert from "node:assert/strict"
import { PRIORITY, TrickDirector } from "../src/director.mjs"
import { DUR } from "../src/skater.mjs"

let checks = 0
const ok = (name) => { checks++; console.log(`PASS ${name}`) }

let now = 1_000_000
const d = new TrickDirector({ now: () => now })

// ---- admission ------------------------------------------------------------
assert.equal(d.submit("push", 100), true)
assert.equal(d.submit("push", 100), false, "same ts must be rejected (file re-read)")
assert.equal(d.submit("nope", 101), false, "unknown trick must be rejected")
assert.equal(d.submit("kickflip", 99), false, "older ts must be rejected")
ok("accepts a fresh valid event; rejects stale, duplicate and unknown ones")

// ---- playback -------------------------------------------------------------
let f = d.tick()
assert.deepEqual(f, { state: "push", lt: 0, t: 0 })
now += 500
f = d.tick()
assert.equal(f.state, "push")
assert.ok(Math.abs(f.lt - 0.5) < 1e-9, `expected 0.5s local time, got ${f.lt}`)
ok("tick advances local time inside a trick")

now += DUR.push * 1000
assert.equal(d.tick(), null)
assert.equal(d.current, null)
ok("tick returns null when the queue is empty again")

// ---- combo order + single landing ----------------------------------------
now = 2_000_000
const combo = new TrickDirector({ now: () => now })
assert.equal(combo.submitCombo(["ollie", "kickflip"], 200), true)
assert.deepEqual(combo.queue, ["ollie", "kickflip", "land"], "one landing, at the end")
const seen = []
for (let i = 0; i < 60; i++) {
  const t = combo.tick()
  if (t) seen.push(t.state)
  now += 100
}
const order = seen.filter((s, i) => i === 0 || s !== seen[i - 1])
assert.deepEqual(order, ["ollie", "kickflip", "land"])
ok("combo plays in order and lands once at the end")

// ---- priority -------------------------------------------------------------
now = 3_000_000
const p = new TrickDirector({ now: () => now })
p.submit("treflip", 300)
p.tick()
now += 200
assert.equal(p.submit("push", 301), false, "push must not cancel a treflip")
assert.equal(p.submit("bail", 302), true, "bail outranks a treflip")
assert.ok(PRIORITY.bail > PRIORITY.treflip && PRIORITY.treflip > PRIORITY.push)
ok("priority blocks pushes but lets bail preempt")

// ---- minHold --------------------------------------------------------------
now = 3_100_000
const q = new TrickDirector({ now: () => now, autoLand: false })
q.submit("push", 400)
q.tick()
now += 50
assert.equal(q.submit("push", 401), false, "minHold protects the first frames")
now += 200
assert.equal(q.submit("push", 402), true)
ok("minHoldMs protects a trick that just started")

// ---- autoLand switch ------------------------------------------------------
const r = new TrickDirector({ now: () => now, autoLand: false })
assert.equal(r.submit("kickflip", 500), true)
assert.deepEqual(r.queue, ["kickflip"], "autoLand=no must not queue a landing")
assert.ok(!r.queue.includes("land"))
ok("autoLand can be disabled")

// ---- clear ----------------------------------------------------------------
combo.clear()
assert.equal(combo.pending, 0)
assert.equal(combo.current, null)
ok("clear empties the queue and the current trick")

// ---- unknown combo --------------------------------------------------------
const s = new TrickDirector({ now: () => now })
assert.equal(s.submitCombo([], 600), false)
assert.equal(s.submitCombo(["nope"], 601), false)
assert.equal(s.submitCombo(["ollie"], 602), true)
ok("combos reject empty/unknown lists")

console.log(`\nDIRECTOR PASS — ${checks} checks`)
