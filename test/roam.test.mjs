#!/usr/bin/env node
/**
 * Roam bounce tests. Pure math only — no terminal or kitty needed.
 */

import assert from "node:assert/strict"
import { createRoam, stepRoam } from "../src/roam.mjs"

let checks = 0
const ok = (name) => { checks++; console.log(`PASS ${name}`) }

const pos = createRoam({ cols: 40, rows: 20, spanCols: 10, spanRows: 8 })
assert.equal(pos.maxCol, 30)
assert.equal(pos.maxRow, 12)
assert.ok(pos.x >= 1 && pos.x <= pos.maxCol)
assert.ok(pos.y >= 1 && pos.y <= pos.maxRow)
ok("roam starts inside the pane and knows its travel limits")

let p = { ...pos }
let flips = 0
for (let i = 0; i < 2000; i++) {
  const before = p.vx
  p = stepRoam(p, 1 / 12)
  assert.ok(p.x >= 1 && p.x <= p.maxCol, `x escaped: ${p.x}`)
  assert.ok(p.y >= 1 && p.y <= p.maxRow, `y escaped: ${p.y}`)
  if (Math.sign(p.vx) !== Math.sign(before)) flips++
}
assert.ok(flips > 0, "the pet should bounce off a side wall within 2000 frames")
ok("stepping clamps every frame and reflects at the walls")

// A huge dt is clamped, so a stall cannot teleport the pet outside the pane.
const jump = stepRoam({ x: 29, y: 11, vx: 40, vy: 40, maxCol: 30, maxRow: 12 }, 10)
assert.ok(jump.x >= 1 && jump.x <= 30)
assert.ok(jump.y >= 1 && jump.y <= 12)
ok("a long frame is clamped instead of teleporting the image")

// A pane exactly the image size has no travel room and must not oscillate.
const tiny = createRoam({ cols: 10, rows: 8, spanCols: 10, spanRows: 8 })
assert.equal(tiny.maxCol, 1)
assert.equal(tiny.maxRow, 1)
const stayed = stepRoam({ ...tiny }, 1)
assert.equal(stayed.x, 1)
assert.equal(stayed.y, 1)
ok("a pane the same size as the image stays at cell 1,1")

assert.throws(() => createRoam({ cols: 0, rows: 20, spanCols: 4, spanRows: 4 }), /bad cols/)
ok("invalid geometry is rejected")

console.log(`\nROAM PASS — ${checks} checks`)
