/**
 * Image loading for model materials.
 *
 * PNG is decoded in-process (see png-decode.mjs). JPEG is common in glTF
 * exports but writing a JPEG decoder here would be a project of its own, so on
 * macOS we hand the bytes to `sips` and decode the PNG it produces. If sips is
 * missing, the caller falls back to the material's base colour.
 */

import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { decodePng, isPng } from "./png-decode.mjs"

const JPEG_MAGIC = [0xff, 0xd8, 0xff]

export function isJpeg(buffer) {
  return Boolean(buffer && buffer.length >= 3 && JPEG_MAGIC.every((b, i) => buffer[i] === b))
}

export function sniffImage(buffer) {
  if (isPng(buffer)) return "png"
  if (isJpeg(buffer)) return "jpeg"
  return "unknown"
}

/**
 * Decode PNG or JPEG bytes to RGBA. JPEG goes through sips on macOS only.
 *
 * @param {Buffer|Uint8Array} buffer
 * @param {{name?: string}} [opts]
 * @returns {{width:number,height:number,rgba:Uint8Array,format:string}}
 */
export function decodeImage(buffer, { name = "image" } = {}) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  const kind = sniffImage(bytes)
  if (kind === "png") {
    const img = decodePng(bytes)
    return { ...img, format: "png" }
  }
  if (kind !== "jpeg") {
    throw new Error(`texture ${name}: unsupported image format (need PNG or JPEG)`)
  }
  if (process.platform !== "darwin") {
    throw new Error(`texture ${name}: JPEG needs macOS sips; export the texture as PNG`)
  }

  const dir = mkdtempSync(join(tmpdir(), "agentpet-img-"))
  const input = join(dir, "in.jpg")
  const output = join(dir, "out.png")
  try {
    writeFileSync(input, bytes)
    execFileSync("sips", ["-s", "format", "png", input, "--out", output], {
      stdio: ["ignore", "ignore", "pipe"],
      timeout: 20_000,
    })
    const img = decodePng(readFileSync(output))
    return { ...img, format: "jpeg" }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
