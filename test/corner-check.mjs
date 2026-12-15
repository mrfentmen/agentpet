#!/usr/bin/env node
/**
 * Automated acceptance check for a corner-parked pet, using a real kitty
 * window screenshot as ground truth.
 *
 *   kitten @ screenshot /tmp/shot.png          # kitty renders its own window
 *   node test/corner-check.mjs --png /tmp/shot.png \
 *        --cols 97 --rows 30 --cell 16x32 --size 160 --corner bottom-right \
 *        --downscale 2 --pad-x 16 --pad-y 16
 *
 * The expected image box is computed with the same pure math the pet uses
 * (src/place.mjs), then translated from cell coordinates into screenshot
 * pixels. We assert that a meaningful cluster of non-background pixels sits
 * inside that box and that the cluster is not smeared across the screenshot,
 * which catches both "nothing rendered" and "rendered in the wrong place".
 *
 * Exit codes: 0 = pass, 1 = fail, 2 = usage/decoder error.
 */

import { loadPngPixels, downscale } from "./screenshot-verify.mjs"
import { cornerCursor } from "../src/place.mjs"
import { pathToFileURL } from "node:url"

const USAGE = [
  "usage: node test/corner-check.mjs --png FILE --cols N --rows N --cell WxH [options]",
  "  --size N          image size in pixels (default 160)",
  "  --corner NAME     top-left | top-right | bottom-left | bottom-right (default bottom-right)",
  "  --margin N        margin in cells (default 1)",
  "  --pad-x N         window padding left of the text area, screenshot px (default 0)",
  "  --pad-y N         window padding above the text area, screenshot px (default 0)",
  "  --downscale N     shrink screenshot by N first (2 for Retina, default 1)",
  "  --min N           minimum non-background pixels in the box (default 80)",
  "  --bg RRGGBB       background colour (default 000000)",
  "  --bg-tol N        per-channel background tolerance (default 10)",
  "  --json            print JSON instead of the one-line summary",
].join("\n")

function parseArgs(argv) {
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const m = argv[i].match(/^--([^=]+)(?:=(.*))?$/)
    if (!m) continue
    if (m[2] !== undefined) flags[m[1]] = m[2]
    else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) flags[m[1]] = argv[++i]
    else flags[m[1]] = true
  }
  return flags
}

function parseColor(text) {
  const t = String(text).trim().replace(/^#/, "")
  const hex = t.match(/^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i)
  if (hex) return { r: parseInt(hex[1], 16), g: parseInt(hex[2], 16), b: parseInt(hex[3], 16) }
  const dec = t.match(/^(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})$/)
  if (dec) {
    const [r, g, b] = [Number(dec[1]), Number(dec[2]), Number(dec[3])]
    if (r > 255 || g > 255 || b > 255) throw new Error(`colour out of range: ${text}`)
    return { r, g, b }
  }
  throw new Error(`cannot parse colour "${text}" (use RRGGBB or r,g,b)`)
}

function parseCell(text) {
  const m = String(text).match(/^(\d+)x(\d+)$/i)
  if (!m) throw new Error(`cannot parse --cell "${text}" (use WxH, e.g. 16x32)`)
  const width = Number(m[1]), height = Number(m[2])
  if (width < 1 || height < 1) throw new Error(`--cell must be positive, got ${text}`)
  return { width, height }
}

function num(flags, name, fallback) {
  if (flags[name] === undefined) return fallback
  const v = Number(flags[name])
  if (!Number.isFinite(v)) throw new Error(`--${name} must be a number, got ${flags[name]}`)
  return v
}

/** Shrink a box and clip it to the image. Returns null when nothing remains. */
function clipBox(box, px) {
  const x0 = Math.max(0, Math.min(px.width - 1, Math.floor(box.x)))
  const y0 = Math.max(0, Math.min(px.height - 1, Math.floor(box.y)))
  const x1 = Math.max(x0, Math.min(px.width - 1, Math.floor(box.x + box.w) - 1))
  const y1 = Math.max(y0, Math.min(px.height - 1, Math.floor(box.y + box.h) - 1))
  if (x1 < x0 || y1 < y0) return null
  return { x0, y0, x1, y1, w: x1 - x0 + 1, h: y1 - y0 + 1 }
}

/** Count non-background pixels in a clipped box and locate their bbox. */
function scanBox(px, box, bg, bgTol) {
  let count = 0
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (let y = box.y0; y <= box.y1; y++) {
    for (let x = box.x0; x <= box.x1; x++) {
      const o = (y * px.width + x) * 4
      const diff = Math.max(
        Math.abs(px.data[o] - bg.r),
        Math.abs(px.data[o + 1] - bg.g),
        Math.abs(px.data[o + 2] - bg.b),
      )
      if (diff <= bgTol) continue
      count++
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
    }
  }
  const bbox = count > 0 ? { x0: minX, y0: minY, x1: maxX, y1: maxY } : null
  return { count, bbox }
}

function main(argv) {
  const flags = parseArgs(argv)
  if (flags.help || !flags.png || flags.cols === undefined || flags.rows === undefined || flags.cell === undefined) {
    console.error(USAGE)
    return 2
  }

  try {
    const cols = num(flags, "cols", 0)
    const rows = num(flags, "rows", 0)
    if (!(cols > 0) || !(rows > 0)) throw new Error("--cols and --rows must be positive")
    const cell = parseCell(flags.cell)
    const size = num(flags, "size", 160)
    const margin = num(flags, "margin", 1)
    const scale = Math.max(1, Math.floor(num(flags, "downscale", 1)))
    const min = num(flags, "min", 80)
    const bg = parseColor(flags.bg === undefined ? "000000" : flags.bg)
    const bgTol = num(flags, "bg-tol", 10)
    const corner = flags.corner === undefined ? "bottom-right" : String(flags.corner)
    // The OS-window screenshot includes kitty's padding, while cell (1,1) is
    // the text-area origin after the padding. Pass padding*2 for Retina.
    const padX = num(flags, "pad-x", 0)
    const padY = num(flags, "pad-y", 0)

    const at = cornerCursor({
      cols, rows,
      cellW: cell.width, cellH: cell.height,
      imgW: size, imgH: size,
      margin,
      corner,
    })

    // Cell coordinates -> screenshot pixels -> downscaled pixels.
    const expected = {
      x: (padX + (at.col - 1) * cell.width) / scale,
      y: (padY + (at.row - 1) * cell.height) / scale,
      w: size / scale,
      h: size / scale,
    }

    const px = scale === 1 ? loadPngPixels(String(flags.png)) : downscale(loadPngPixels(String(flags.png)), scale)
    const box = clipBox(expected, px)
    if (!box) throw new Error(`expected box ${JSON.stringify(expected)} is outside the ${px.width}x${px.height} screenshot`)

    const { count, bbox } = scanBox(px, box, bg, bgTol)
    const inside = bbox !== null && bbox.x0 >= box.x0 && bbox.y0 >= box.y0 && bbox.x1 <= box.x1 && bbox.y1 <= box.y1
    const smeared = bbox !== null && bbox.x0 <= 0 && bbox.y0 <= 0 && bbox.x1 >= px.width - 1 && bbox.y1 >= px.height - 1

    const checks = {
      enoughPixels: count >= min,
      hasCluster: bbox !== null,
      clusterInsideBox: inside,
      notSmearedAcrossScreenshot: !smeared,
    }
    const pass = Object.values(checks).every(Boolean)
    const result = {
      file: String(flags.png),
      screenshot: { width: px.width, height: px.height, downscale: scale },
      geometry: { cols, rows, cell, size, corner, margin, padX, padY },
      cursor: at,
      expected,
      box,
      bg,
      bgTol,
      min,
      count,
      bbox,
      checks,
      pass,
    }

    if (flags.json) {
      console.log(JSON.stringify(result))
    } else {
      const where = bbox ? `bbox ${bbox.x0},${bbox.y0}..${bbox.x1},${bbox.y1}` : "no cluster"
      const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k)
      console.log(
        `${pass ? "PASS" : "FAIL"} ${flags.png} ${px.width}x${px.height} ` +
          `corner=${corner} at=${at.row},${at.col} box=${box.x0},${box.y0} ${box.w}x${box.h} ` +
          `non-bg=${count} (min ${min}) ${where}` +
          (pass ? "" : ` — failed: ${failed.join(",")}`),
      )
    }
    return pass ? 0 : 1
  } catch (e) {
    console.error(`corner-check error: ${e && e.message ? e.message : e}`)
    return 2
  }
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (invokedDirectly) process.exit(main(process.argv.slice(2)))
