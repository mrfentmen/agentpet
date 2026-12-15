#!/usr/bin/env node
/**
 * Verify a PNG screenshot saved by `kitten @ screenshot FILE`.
 *
 * Kitty renders its own window into that PNG, so this is the only pixel
 * ground truth available without Screen Recording permission. We decode it
 * with an independent decoder (macOS `sips` -> BMP) and hand-parse the BMP
 * exactly like test/png-roundtrip.mjs does, then answer colour questions.
 *
 * Note: Retina screenshots are 2x the terminal's point grid. Use
 * downscale(px, 2) before comparing against cell/point coordinates.
 */

import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

/**
 * Decode a PNG into a top-down RGBA buffer via sips -> BMP.
 * @returns {{width:number, height:number, data:Buffer}}
 */
export function loadPngPixels(path) {
  const dir = mkdtempSync(join(tmpdir(), "agentpet-shot-"))
  const bmpPath = join(dir, "shot.bmp")
  try {
    execFileSync("sips", ["-s", "format", "bmp", path, "--out", bmpPath], {
      stdio: ["ignore", "ignore", "pipe"],
    })
    return parseBmp(readFileSync(bmpPath))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Hand-parse a 24/32-bpp BI_RGB BMP (sips output) into top-down RGBA. */
function parseBmp(bmp) {
  if (bmp.length < 54) throw new Error(`BMP too short: ${bmp.length} bytes`)
  if (bmp[0] !== 0x42 || bmp[1] !== 0x4d) throw new Error("not a BMP (missing BM signature)")

  const off = bmp.readUInt32LE(10)
  const dib = bmp.readUInt32LE(14)
  const width = bmp.readInt32LE(18)
  const rawHeight = bmp.readInt32LE(22)
  const bpp = bmp.readUInt16LE(28)
  const compression = dib >= 40 ? bmp.readUInt32LE(30) : 0

  if (width <= 0) throw new Error(`BMP has invalid width ${width}`)
  if (bpp !== 24 && bpp !== 32) throw new Error(`unexpected BMP bpp ${bpp}`)
  // sips emits BI_BITFIELDS (3) for 32bpp screenshots; BI_RGB (0) is also fine.
  if (compression !== 0 && compression !== 3 && compression !== 6) {
    throw new Error(`unexpected BMP compression ${compression} (want BI_RGB or BI_BITFIELDS)`)
  }
  if (dib < 40) throw new Error(`unexpected BMP DIB header size ${dib}`)

  // Channel masks sit right after a 40-byte header, and at the same file
  // offsets inside the V4/V5 headers sips actually writes.
  let masks = null
  if (compression === 3 || compression === 6) {
    masks = {
      r: bmp.readUInt32LE(54),
      g: bmp.readUInt32LE(58),
      b: bmp.readUInt32LE(62),
      a: dib >= 56 ? bmp.readUInt32LE(66) : 0,
    }
  }

  const height = Math.abs(rawHeight)
  const bottomUp = rawHeight > 0
  const bytesPerPx = bpp / 8
  const stride = Math.ceil((width * bytesPerPx) / 4) * 4
  const need = off + stride * height
  if (bmp.length < need) {
    throw new Error(`truncated BMP: have ${bmp.length} bytes, need ${need}`)
  }

  const channel = masks
    ? (value, mask) => {
        if (!mask) return 0
        let shift = 0
        while (((mask >>> shift) & 1) === 0 && shift < 32) shift++
        const max = mask >>> shift
        const raw = (value & mask) >>> shift
        return max === 255 ? raw : Math.round((raw / max) * 255)
      }
    : null

  const data = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    const srcY = bottomUp ? height - 1 - y : y
    for (let x = 0; x < width; x++) {
      const s = off + srcY * stride + x * bytesPerPx
      const d = (y * width + x) * 4
      if (channel) {
        const value = ((bmp[s + 3] << 24) | (bmp[s + 2] << 16) | (bmp[s + 1] << 8) | bmp[s]) >>> 0
        data[d] = channel(value, masks.r)
        data[d + 1] = channel(value, masks.g)
        data[d + 2] = channel(value, masks.b)
        data[d + 3] = masks.a ? channel(value, masks.a) : 255
      } else {
        data[d] = bmp[s + 2] // BMP stores BGR
        data[d + 1] = bmp[s + 1]
        data[d + 2] = bmp[s]
        data[d + 3] = bytesPerPx === 4 ? bmp[s + 3] : 255
      }
    }
  }
  return { width, height, data }
}

/** Pixel at (x, y) as {r,g,b}. Throws when out of bounds. */
export function colorAt(px, x, y) {
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= px.width || y >= px.height) {
    throw new RangeError(`colorAt out of bounds: (${x},${y}) in ${px.width}x${px.height}`)
  }
  const o = (y * px.width + x) * 4
  return { r: px.data[o], g: px.data[o + 1], b: px.data[o + 2] }
}

function clampRegion(px, region) {
  if (!region) return { x0: 0, y0: 0, x1: px.width - 1, y1: px.height - 1 }
  const x0 = Math.max(0, Math.min(px.width - 1, Math.floor(region.x)))
  const y0 = Math.max(0, Math.min(px.height - 1, Math.floor(region.y)))
  const x1 = Math.max(x0, Math.min(px.width - 1, Math.floor(region.x + region.w) - 1))
  const y1 = Math.max(y0, Math.min(px.height - 1, Math.floor(region.y + region.h) - 1))
  return { x0, y0, x1, y1 }
}

function matches(data, o, target, tol) {
  return (
    Math.abs(data[o] - target.r) <= tol &&
    Math.abs(data[o + 1] - target.g) <= tol &&
    Math.abs(data[o + 2] - target.b) <= tol
  )
}

/** Number of pixels within `tol` of target inside `region` (whole image by default). */
export function countColor(px, target, { tol = 8, region = null } = {}) {
  const { x0, y0, x1, y1 } = clampRegion(px, region)
  let count = 0
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (matches(px.data, (y * px.width + x) * 4, target, tol)) count++
    }
  }
  return count
}

/** Inclusive bounding box of matching pixels, plus count. null when none match. */
export function bboxOfColor(px, target, { tol = 8, region = null } = {}) {
  const { x0, y0, x1, y1 } = clampRegion(px, region)
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, count = 0
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (!matches(px.data, (y * px.width + x) * 4, target, tol)) continue
      count++
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
    }
  }
  if (count === 0) return null
  return { x0: minX, y0: minY, x1: maxX, y1: maxY, count }
}

/** Nearest-neighbour downscale (Retina 2x -> point grid). factor >= 1. */
export function downscale(px, factor) {
  const f = Math.max(1, Math.floor(factor))
  if (f === 1) return { width: px.width, height: px.height, data: Buffer.from(px.data) }
  const width = Math.max(1, Math.floor(px.width / f))
  const height = Math.max(1, Math.floor(px.height / f))
  const data = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const s = (y * f * px.width + x * f) * 4
      const d = (y * width + x) * 4
      data[d] = px.data[s]
      data[d + 1] = px.data[s + 1]
      data[d + 2] = px.data[s + 2]
      data[d + 3] = px.data[s + 3]
    }
  }
  return { width, height, data }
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

function parseRegion(text) {
  const m = String(text).match(/^(-?\d+),(-?\d+),(\d+),(\d+)$/)
  if (!m) throw new Error(`cannot parse region "${text}" (use x,y,w,h)`)
  return { x: Number(m[1]), y: Number(m[2]), w: Number(m[3]), h: Number(m[4]) }
}

function usage() {
  return [
    "usage: node test/screenshot-verify.mjs --png FILE --color RRGGBB [options]",
    "  --tol N          per-channel tolerance (default 8)",
    "  --min N          pass when at least N pixels match (default 1)",
    "  --region x,y,w,h restrict the search",
    "  --downscale N    shrink by N first (2 for Retina screenshots)",
    "  --json           print JSON instead of the one-line summary",
  ].join("\n")
}

function main(argv) {
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const m = argv[i].match(/^--([^=]+)(?:=(.*))?$/)
    if (!m) continue
    if (m[2] !== undefined) flags[m[1]] = m[2]
    else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) flags[m[1]] = argv[++i]
    else flags[m[1]] = true
  }

  if (flags.help || !flags.png || !flags.color) {
    console.error(usage())
    return 2
  }

  try {
    let px = loadPngPixels(String(flags.png))
    const scale = Number(flags.downscale) || 1
    if (scale !== 1) px = downscale(px, scale)
    const target = parseColor(flags.color)
    const tol = flags.tol === undefined ? 8 : Number(flags.tol)
    const min = flags.min === undefined ? 1 : Number(flags.min)
    const region = flags.region ? parseRegion(String(flags.region)) : null
    const bbox = bboxOfColor(px, target, { tol, region })
    const count = bbox ? bbox.count : 0
    const pass = count >= min

    if (flags.json) {
      console.log(JSON.stringify({ file: String(flags.png), width: px.width, height: px.height, color: target, tol, min, count, bbox, pass }))
    } else {
      const where = bbox ? `bbox ${bbox.x0},${bbox.y0}..${bbox.x1},${bbox.y1}` : "no match"
      console.log(
        `${pass ? "PASS" : "FAIL"} ${flags.png} ${px.width}x${px.height} ` +
          `rgb(${target.r},${target.g},${target.b}) tol=${tol} count=${count} (min ${min}) ${where}`
      )
    }
    return pass ? 0 : 1
  } catch (e) {
    console.error(`screenshot-verify error: ${e && e.message ? e.message : e}`)
    return 2
  }
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (invokedDirectly) process.exit(main(process.argv.slice(2)))
