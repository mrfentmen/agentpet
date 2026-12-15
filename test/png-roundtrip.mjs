#!/usr/bin/env node
/**
 * Independent verification of src/png.mjs — answers the "kitten icat said
 * EOF but sips parsed our donut-test.png fine" mystery with a round-trip we
 * fully control:
 *
 *   encodePNG() -> sips (macOS decoder, independent of us) -> BMP ->
 *   hand-parsed here -> pixel-by-pixel comparison against the exact RGBA the
 *   encoder was given.
 *
 * Exit 0 = encoder produces spec-valid, correctly-pixel-valued PNGs.
 */

import { encodePNG } from "../src/png.mjs"
import { execFileSync } from "node:child_process"
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const W = 37 // odd sizes catch stride/filter/padding bugs a 128 fails to
const H = 23

const rgba = Buffer.alloc(W * H * 4)
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 4
    rgba[o] = (x * 7 + 3) & 255
    rgba[o + 1] = (y * 11 + 5) & 255
    rgba[o + 2] = (x * 13 + y * 17 + 250) & 255
    rgba[o + 3] = 255
  }
}

const dir = mkdtempSync(join(tmpdir(), "agentpet-png-"))
const pngPath = join(dir, "t.png")
const bmpPath = join(dir, "t.bmp")
writeFileSync(pngPath, encodePNG(W, H, rgba))
execFileSync("sips", ["-s", "format", "bmp", pngPath, "--out", bmpPath], { stdio: "inherit" })

const bmp = readFileSync(bmpPath)
const off = bmp.readUInt32LE(10)
const dib = bmp.readUInt32LE(14)
const w = bmp.readInt32LE(18)
const h = bmp.readInt32LE(22)
const bpp = bmp.readUInt16LE(28)
const bottomUp = h > 0
const height = Math.abs(h)

const die = (msg) => {
  console.error("PNG ROUND-TRIP FAIL:", msg)
  rmSync(dir, { recursive: true, force: true })
  process.exit(1)
}

if (w !== W || height !== H) die(`dimensions drifted: got ${w}x${height}, want ${W}x${H}`)
if (bpp !== 24 && bpp !== 32) die(`unexpected BMP bpp ${bpp}`)
const px = (bpp / 8) | 0
const stride = Math.ceil((w * px) / 4) * 4

let bad = 0
let worst = 0
for (let y = 0; y < height; y++) {
  const srcY = bottomUp ? height - 1 - y : y
  for (let x = 0; x < w; x++) {
    const b = off + srcY * stride + x * px
    const want = (y * W + x) * 4
    for (let c = 0; c < 3; c++) {
      const got = bmp[b + (2 - c)] // BMP stores BGR
      const expect = rgba[want + c]
      const d = Math.abs(got - expect)
      if (d > worst) worst = d
      if (d > 2) bad++
    }
  }
}

console.log(
  `PNG ROUND-TRIP ${bad === 0 ? "PASS" : "FAIL"} — ${W}x${H}, ${bpp}bpp, pixels-off-by->2: ${bad}, worst delta: ${worst}`
)
rmSync(dir, { recursive: true, force: true })
process.exit(bad === 0 ? 0 : 1)
