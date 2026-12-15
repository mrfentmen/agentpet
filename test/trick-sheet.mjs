#!/usr/bin/env node
/**
 * Contact sheet: every trick, one frame each, composited into a single PNG.
 * Headless (no terminal), so it can be regenerated anywhere and eyeballed with
 * any image viewer.
 *
 *   node test/trick-sheet.mjs [--out FILE] [--cell 128] [--t 0.5]
 *
 * The order printed to stdout matches the grid, left-to-right, top-to-bottom.
 */

import { writeFileSync, mkdirSync } from "node:fs"
import { dirname } from "node:path"
import { encodePNG } from "../src/png.mjs"
import { DUR, TRICK_NAMES, renderSkater, trickLabel } from "../src/skater.mjs"

const flags = {}
for (let i = 2; i < process.argv.length; i++) {
  const m = process.argv[i].match(/^--([^=]+)(?:=(.*))?$/)
  if (!m) continue
  if (m[2] !== undefined) flags[m[1]] = m[2]
  else if (i + 1 < process.argv.length) flags[m[1]] = process.argv[++i]
}

const OUT = flags.out || "/tmp/agentpet-trick-sheet.png"
const CELL = Math.max(32, Number(flags.cell) || 128)
const FRACTION = Math.min(0.99, Math.max(0.01, Number(flags.t) || 0.5))
const COLS = 6
const GAP = 2
const ROWS = Math.ceil(TRICK_NAMES.length / COLS)
const W = COLS * CELL + (COLS - 1) * GAP
const H = ROWS * CELL + (ROWS - 1) * GAP

const BG = [18, 18, 24]
const sheet = Buffer.alloc(W * H * 4)
for (let i = 0; i < W * H; i++) {
  sheet[i * 4] = BG[0]
  sheet[i * 4 + 1] = BG[1]
  sheet[i * 4 + 2] = BG[2]
  sheet[i * 4 + 3] = 255
}

TRICK_NAMES.forEach((state, i) => {
  const cell = renderSkater(CELL, CELL, state, DUR[state] * FRACTION)
  const ox = (i % COLS) * (CELL + GAP)
  const oy = Math.floor(i / COLS) * (CELL + GAP)
  for (let y = 0; y < CELL; y++) {
    for (let x = 0; x < CELL; x++) {
      const s = (y * CELL + x) * 4
      const a = cell[s + 3] / 255
      if (a === 0) continue
      const d = ((oy + y) * W + ox + x) * 4
      for (let c = 0; c < 3; c++) sheet[d + c] = Math.round(cell[s + c] * a + sheet[d + c] * (1 - a))
    }
  }
})

mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, encodePNG(W, H, sheet))

console.log(`wrote ${OUT} — ${W}x${H}, ${CELL}px cells, t=${FRACTION}`)
TRICK_NAMES.forEach((state, i) => {
  const at = `r${Math.floor(i / COLS) + 1}c${(i % COLS) + 1}`
  console.log(`  ${at.padEnd(4)} ${state.padEnd(12)} ${trickLabel(state)}`)
})
