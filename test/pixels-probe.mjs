#!/usr/bin/env node
/**
 * Live pixel probe — run this inside one kitty pane, then take ground truth
 * with `kitten @ screenshot FILE` (kitty renders its own window; no Screen
 * Recording permission needed).
 *
 * Layout (deliberately compact so a 30-row pane never scrolls):
 *   row 1      giant banner (text path)
 *   row 2      DSR-derived geometry
 *   row 3      pure red 32x32 RGBA square at col 1
 *   rows 5-8   A: RGBA f=32   | C: PNG f=100   (side by side)
 *   rows 11-14 B: RGB  f=24   | D: kitty-motion RGB24 variant
 *   rows 18-29 E: 160x160 skater parked bottom-right via src/place.mjs
 *
 * Stays alive so the screenshot sees the final state. Ctrl-C exits.
 */

import { write, sendRawFrame, sendRgbFrame, sendFrame } from "../src/kitty.mjs"
import { transmitRgb24, resetVariant } from "../src/kittyMotionVariant.mjs"
import { renderSkater } from "../src/skater.mjs"
import { encodePNG } from "../src/png.mjs"
import { parseCellSizePx, parseWindowSizePx, cornerCursor, cellSpan } from "../src/place.mjs"

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const out = (s) => write(s)

if (!process.stdout.isTTY) {
  console.error("pixels-probe must run inside a real terminal (kitty)")
  process.exit(1)
}

// ---- measure the terminal -------------------------------------------------
let acc = ""
process.stdin.setRawMode(true)
process.stdin.resume()
process.stdin.setEncoding("utf8")
process.stdin.on("data", (d) => { acc += d })
await out("\x1b[16t\x1b[14t") // cell size, text-area size
await sleep(700)
const cell = parseCellSizePx(acc) || { width: 8, height: 16 }
const winPx = parseWindowSizePx(acc)
process.stdin.setRawMode(false)
process.stdin.pause()

const cols = process.stdout.columns || 80
const rows = process.stdout.rows || 24

// ---- text + geometry ------------------------------------------------------
await out("\x1b[2J\x1b[H")
await out("\x1b[45;1;97m AGENTPET PIXELS PROBE \u2014 if this magenta banner shows, TEXT is fine \x1b[0m\r\n")
await out(`cols=${cols} rows=${rows} cell=${cell.width}x${cell.height}px ` +
  `textArea=${winPx ? `${winPx.width}x${winPx.height}` : "n/a"} isTTY=${process.stdout.isTTY}\r\n`)

// 32x32 pure red square, top-left of row 3
{
  const red = Buffer.alloc(32 * 32 * 4)
  for (let p = 0; p < 32 * 32; p++) {
    red[p * 4] = 255
    red[p * 4 + 1] = 0
    red[p * 4 + 2] = 0
    red[p * 4 + 3] = 255
  }
  await out("\x1b[3;1H")
  await sendRawFrame(red, 32, 32, { home: false })
}

// ---- four transmit variants, 64x64 each -----------------------------------
const label = async (row, col, text) => {
  await out(`\x1b[${row};${col}H\x1b[40;1;97m${text}\x1b[0m`)
}
const rgbFromRgba = (rgba, w, h, bg = [8, 10, 28]) => {
  const rgb = Buffer.alloc(w * h * 3)
  for (let p = 0; p < w * h; p++) {
    const a = rgba[p * 4 + 3] / 255
    for (let c = 0; c < 3; c++) rgb[p * 3 + c] = Math.round(rgba[p * 4 + c] * a + bg[c] * (1 - a))
  }
  return rgb
}

const W = 64
const H = 64

// A: RGBA f=32 (sendRawFrame)
await label(5, 1, "A RGBA f=32")
await out("\x1b[6;1H")
await sendRawFrame(renderSkater(W, H, "ollie", 0.5), W, H, { home: false })

// C: PNG f=100 (sendFrame)
await label(5, 16, "C PNG f=100")
await out("\x1b[6;16H")
await sendFrame(encodePNG(W, H, renderSkater(W, H, "bail", 1.0)), { id: 7001, q: 1, home: false })

// B: RGB f=24 (sendRgbFrame)
await label(11, 1, "B RGB f=24")
await out("\x1b[12;1H")
await sendRgbFrame(rgbFromRgba(renderSkater(W, H, "kickflip", 0.5), W, H), W, H, { home: false, q: 1 })

// D: kitty-motion variant (explicit cursor move + q=2 + prev-id delete)
await label(11, 16, "D kitty-motion")
resetVariant()
await transmitRgb24(rgbFromRgba(renderSkater(W, H, "push", 0.8), W, H), W, H, { row: 12, col: 16, q: 1 })

// ---- skater parked bottom-right ------------------------------------------
const BIG = 160
const span = cellSpan(BIG, BIG, cell.width, cell.height)
const corner = cornerCursor({
  cols, rows, cellW: cell.width, cellH: cell.height,
  imgW: BIG, imgH: BIG, margin: 1, corner: "bottom-right",
})
await label(corner.row - 1, Math.max(1, corner.col - 12), "E corner skater")
await out(`\x1b[${corner.row};${corner.col}H`)
await sendRawFrame(renderSkater(BIG, BIG, "cruise", 0.6), BIG, BIG, { home: false })

await out(`\x1b[${rows};1H\x1b[42;1;30m DONE span=${span.cols}x${span.rows} at row=${corner.row} col=${corner.col} \x1b[0m`)

// Hold the final state for the screenshot.
console.log(`\r\nprobe-hold pid=${process.pid}`)
process.on("SIGINT", () => process.exit(0))
setInterval(() => {}, 1 << 30)
