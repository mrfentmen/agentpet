#!/usr/bin/env node
/**
 * Unit tests for src/place.mjs — the pure corner-placement math.
 *
 * Geometry used throughout: a 97x30 pane with 16x32 px cells holds a 160x160
 * image in 10x5 cells, leaving one margin cell on every side.
 */

import assert from "node:assert/strict"
import {
  parseCellSizePx,
  parseWindowSizePx,
  cellSpan,
  fitToCorner,
  cornerCursor,
} from "../src/place.mjs"

let checks = 0
const ok = (name) => {
  checks++
  console.log(`PASS ${name}`)
}

try {
  // ---- DSR parsing --------------------------------------------------------
  assert.deepEqual(parseCellSizePx("\x1b[6;32;16t"), { width: 16, height: 32 })
  ok("parseCellSizePx reads ESC[6;<h>;<w>t")

  assert.deepEqual(parseCellSizePx("junk\x1b[6;32;16tmore\x1b[6;27;14t"), { width: 14, height: 27 })
  ok("parseCellSizePx keeps the last reply")

  assert.equal(parseCellSizePx("no reply here"), null)
  assert.equal(parseCellSizePx(""), null)
  ok("parseCellSizePx rejects junk and empty input")

  assert.deepEqual(parseWindowSizePx("\x1b[4;960;1600t"), { width: 1600, height: 960 })
  assert.equal(parseWindowSizePx("\x1b[6;32;16t"), null)
  ok("parseWindowSizePx reads ESC[4;<h>;<w>t and ignores cell replies")

  // ---- cell spans ---------------------------------------------------------
  assert.deepEqual(cellSpan(160, 160, 16, 32), { cols: 10, rows: 5 })
  assert.deepEqual(cellSpan(161, 161, 16, 32), { cols: 11, rows: 6 })
  assert.deepEqual(cellSpan(1, 1, 16, 32), { cols: 1, rows: 1 })
  ok("cellSpan rounds up and never returns zero cells")

  // ---- fitting ------------------------------------------------------------
  const fit = fitToCorner(160, 160, { cols: 97, rows: 30, cellW: 16, cellH: 32, margin: 1 })
  assert.deepEqual(fit, { width: 160, height: 160 })
  ok("fitToCorner leaves an image that already fits untouched")

  const huge = fitToCorner(100000, 50000, { cols: 97, rows: 30, cellW: 16, cellH: 32, margin: 1 })
  assert.ok(huge.width <= 95 * 16, `width ${huge.width} should fit 95 cells`)
  assert.ok(huge.height <= 28 * 32, `height ${huge.height} should fit 28 rows`)
  assert.ok(huge.width >= 1 && huge.height >= 1)
  ok("fitToCorner shrinks oversized images inside the margins")

  // ---- corners (97x30, 160px image -> 10x5 cells, margin 1) ---------------
  const base = { cols: 97, rows: 30, cellW: 16, cellH: 32, imgW: 160, imgH: 160, margin: 1 }
  assert.deepEqual(cornerCursor({ ...base, corner: "top-left" }), {
    row: 2, col: 2, imageCols: 10, imageRows: 5, fits: true,
  })
  assert.deepEqual(cornerCursor({ ...base, corner: "top-right" }), {
    row: 2, col: 87, imageCols: 10, imageRows: 5, fits: true,
  })
  assert.deepEqual(cornerCursor({ ...base, corner: "bottom-left" }), {
    row: 25, col: 2, imageCols: 10, imageRows: 5, fits: true,
  })
  assert.deepEqual(cornerCursor({ ...base, corner: "bottom-right" }), {
    row: 25, col: 87, imageCols: 10, imageRows: 5, fits: true,
  })
  ok("cornerCursor returns exact 1-based anchors for all four corners")

  const over = cornerCursor({
    cols: 97, rows: 30, cellW: 16, cellH: 32, imgW: 2000, imgH: 2000, margin: 1, corner: "bottom-right",
  })
  assert.equal(over.fits, false)
  assert.ok(over.row >= 1 && over.row <= 30, `row ${over.row} in bounds`)
  assert.ok(over.col >= 1 && over.col <= 97, `col ${over.col} in bounds`)
  ok("cornerCursor clamps an oversized image and reports fits=false")
} catch (e) {
  console.error(`PLACE TESTS FAIL — after ${checks} passing checks`)
  console.error(e)
  process.exit(1)
}

console.log(`PLACE TESTS PASS — ${checks} checks`)
